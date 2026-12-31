import { APP_GUARD } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { throttlers } from '../common/throttle/client-throttle';
import { unauthorized } from '../common/errors';
import { RouterOnboardingController } from './router-onboarding.controller';
import { RouterOnboardingService } from './router-onboarding.service';
import { SitesService } from './sites.service';

/** Several routers often share one public address (one uplink, or the carrier's NAT). */
describe('Router check-in limit', () => {
  let app: INestApplication;
  const known = new Set(Array.from({ length: 30 }, (_, i) => `router-token-number-${String(i).padStart(3, '0')}`));

  beforeEach(async () => {
    const check = (token: string) => (known.has(token) ? Promise.resolve({ ok: true }) : Promise.reject(unauthorized('Unknown router')));
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot({ throttlers: throttlers() })],
      controllers: [RouterOnboardingController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: RouterOnboardingService, useValue: { heartbeat: check, graceList: (t: string) => check(t).then(() => '# list') } },
        { provide: SitesService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });
  afterEach(() => app.close());

  const beat = (token?: string) => {
    const r = request(app.getHttpServer() as App).post('/r/heartbeat');
    return (token ? r.set('Authorization', `Bearer ${token}`) : r).send({}).then((x) => x.status);
  };

  it('lets every router behind one address check in', async () => {
    const answers: number[] = [];
    for (const t of known) answers.push(await beat(t));
    expect(answers.filter((s) => s !== 201)).toEqual([]);
  });

  it('lets every router behind one address fetch its saved customer list', async () => {
    const answers: number[] = [];
    for (const t of known) answers.push((await request(app.getHttpServer() as App).get('/r/agent/grace.rsc').set('Authorization', `Bearer ${t}`)).status);
    expect(answers.filter((s) => s !== 200)).toEqual([]);
  });

  it('still limits one router that checks in too often, without stopping the others', async () => {
    const [one, two] = [...known];
    for (let i = 0; i < 12; i++) expect(await beat(one)).toBe(201);
    expect(await beat(one)).toBe(429);
    expect(await beat(two)).toBe(201);
  });

  it('still limits an unknown caller, also one that changes its token each time', async () => {
    const answers: number[] = [];
    for (let i = 0; i < 14; i++) answers.push(await beat());
    expect(answers.slice(0, 12).every((s) => s === 401)).toBe(true);
    expect(answers.slice(12)).toEqual([429, 429]);
    // A made-up token gets no more tries than no token.
    expect(await beat('made-up-token-000-000-000')).toBe(429);
    expect(await beat('made-up-token-000-000-001')).toBe(429);
    // The routers at that address are not affected.
    expect(await beat([...known][0])).toBe(201);
  });
});
