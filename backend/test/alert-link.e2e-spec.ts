import { Pool } from 'pg';
import { AlertsService } from '../src/alerts/alerts.service';
import { env } from '../src/config/env';
import { assertStagingDatabase, dataFingerprint, markStagingDatabase } from '../src/config/staging-database';
import { assertRightDatabase } from '../src/config/staging-start';
import { DatabaseService } from '../src/database/database.service';
import { EmailSender } from '../src/messaging/senders';
import { createTestContext, setupTenant, type TestContext } from './helpers';

jest.setTimeout(120_000);

describe('Alerts and the staging database (e2e)', () => {
  let ctx: TestContext;
  const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    env.ALERT_EMAIL_TO = [];
    await ctx?.close();
  });

  it('the link in an urgent alert confirms it only when a person presses the button', async () => {
    env.ALERT_EMAIL_TO = ['first@ops.test'];
    const mail = jest.spyOn(ctx.app.get<EmailSender>(EmailSender), 'send').mockResolvedValue(undefined);
    await ctx.app.get(AlertsService).notify({ kind: 'service.worker', title: 'The background worker has stopped', body: 'x', severity: 'critical', ends: 'resolve' });
    const link = /\/alerts\/[0-9a-f]{32}/.exec(mail.mock.calls[0][0].text)![0];

    const page = await ctx.http().get(link).expect(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.text).toContain('I am on it');
    expect((await ctx.http().post(link).type('form').send('')).text).toContain('Confirmed');
    expect((await ctx.http().get(`/alerts/${'0'.repeat(32)}`)).text).toContain('Nothing to confirm');
  });

  it('staging needs a marked database; a normal server runs on every other one', async () => {
    const pool = ctx.app.get(DatabaseService).pool;
    const mark = async (text: string | null) => {
      const { rows } = await ctx.admin.query('select quote_ident(current_database()) as name');
      await ctx.admin.query(`comment on database ${rows[0].name} is ${text === null ? 'null' : `'${text}'`}`);
    };
    await expect(assertStagingDatabase(pool, undefined)).rejects.toThrow('not marked');
    await expect(assertRightDatabase(pool, logger)).resolves.toBeUndefined();
    await expect(assertRightDatabase({ query: () => Promise.reject(new Error('permission denied')) } as never, logger)).resolves.toBeUndefined();
    await setupTenant(ctx);
    // This one holds accounts, like the live one: it can never be marked by mistake.
    await expect(markStagingDatabase(ctx.admin)).rejects.toThrow('already holds accounts');

    await mark('netport:staging');
    try {
      await expect(assertStagingDatabase(pool, undefined)).resolves.toBeUndefined();
      // A staging copy that lost APP_ENV has lost its blocks as well.
      await expect(assertRightDatabase(pool, logger)).rejects.toThrow('APP_ENV');
      await ctx.admin.query("insert into platform_users (email, full_name) values ('owner@staging.test', 'Owner')");
      const data = await dataFingerprint(pool);
      expect(data).toMatch(/^[0-9a-f]{32}$/);
      await expect(assertStagingDatabase(pool, `DATA:${data}`)).rejects.toThrow('copy of the live data');
    } finally {
      await mark(null);
    }
  });

  it('an empty database can be marked, once', async () => {
    const url = new URL(process.env.MIGRATION_DATABASE_URL!);
    const name = `${url.pathname.slice(1)}_empty`;
    await ctx.admin.query(`create database ${name}`);
    url.pathname = `/${name}`;
    const empty = new Pool({ connectionString: url.toString(), max: 1 });
    try {
      expect(await markStagingDatabase(empty)).toBe('marked');
      expect(await markStagingDatabase(empty)).toBe('already');
      await expect(assertStagingDatabase(empty, undefined)).resolves.toBeUndefined();
    } finally {
      await empty.end();
      await ctx.admin.query(`drop database ${name}`);
    }
  });
});
