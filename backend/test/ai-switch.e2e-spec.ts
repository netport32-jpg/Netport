import { AssistantService } from '../src/assistant/assistant.service';
import { MockAgentProvider, text } from '../src/assistant/mock.provider';
import { AgentModelProvider } from '../src/assistant/provider';
import { hashPassword } from '../src/auth/passwords';
import { QUEUES } from '../src/queues/queue.service';
import { auth, createCustomer, createTestContext, enrollAtSignIn, PASSWORD, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

describe('AI off switch for every ISP', () => {
  let ctx: TestContext;
  let owner: string;
  let mock: MockAgentProvider;
  const isps: { t: TenantFixture; token: string }[] = [];

  const say = async (i: number, body: string) => {
    await ctx.http().post('/me/assistant/messages').set(auth(isps[i].token)).send({ text: body }).expect(201);
  };
  const answer = async () => {
    for (const j of ctx.queue.take(QUEUES.assistant, 'reply')) {
      const d = j.data as { tenantId: string; conversationId: string };
      await ctx.app.get(AssistantService).processConversation(d.tenantId, d.conversationId);
    }
  };
  const chat = async (i: number) => (await ctx.http().get('/me/assistant').set(auth(isps[i].token)).expect(200)).body;
  const flip = (to: 'on' | 'off', reason: string, token = owner) => ctx.http().post(`/platform/assistant/switch/${to}`).set(auth(token)).send({ reason });

  beforeAll(async () => {
    ctx = await createTestContext();
    mock = ctx.app.get(MockAgentProvider);
    const email = `${uniq('root')}@netport.test`;
    await ctx.admin.query(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const { challenge } = (await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200)).body;
    owner = (await enrollAtSignIn(ctx, challenge, email)).body.accessToken as string;
    for (let i = 0; i < 2; i++) {
      const t = await setupTenant(ctx);
      const c = await createCustomer(ctx, t, t.planId);
      await ctx.http().patch('/assistant/settings').set(auth(t.ownerToken)).send({ enabled: true, answerApp: true }).expect(200);
      await ctx.http().post(`/platform/assistant/tenants/${t.tenantId}/credit`).set(auth(owner)).send({ credits: 100_000 }).expect(201);
      isps.push({ t, token: await subscriberLogin(ctx, t, c.phone) });
    }
    mock.reset();
  });
  afterAll(() => ctx.close());

  it('only NetPort can use it, with a reason', async () => {
    await flip('off', 'Trying it myself', isps[0].t.ownerToken).expect(403);
    await flip('off', 'no').expect(400);
    expect((await ctx.http().get('/platform/assistant/switch').set(auth(owner)).expect(200)).body).toEqual({ off: false, reason: null, changedBy: null, changedAt: null });
  });

  it('sends every chat to people at once, also one the AI was about to answer', async () => {
    await say(0, 'How much is my package?'); // queued for the AI, not answered yet
    expect((await flip('off', 'Wrong answers about prices').expect(200)).body).toMatchObject({ off: true, reason: 'Wrong answers about prices' });
    await answer();
    await say(1, 'My internet is slow');
    await answer();
    expect(mock.requests).toHaveLength(0);
    for (const i of [0, 1]) expect(await chat(i)).toMatchObject({ assistantOn: false, conversation: { status: 'waiting' } });
    await expect(ctx.app.get(AgentModelProvider).complete({ model: 'x', system: '', tools: [], messages: [] })).rejects.toThrow(/paused AI/);
    await expect(ctx.app.get(AssistantService).oneShot(isps[0].t.tenantId, 's', 'p')).rejects.toThrow(/paused AI/);
    expect(mock.requests).toHaveLength(0);
  });

  it('comes back with every ISP as it was', async () => {
    const settings = async () => (await ctx.http().get('/assistant/settings').set(auth(isps[1].t.ownerToken)).expect(200)).body;
    expect(await settings()).toMatchObject({ enabled: true, pausedByNetport: true });
    await flip('on', 'Prices corrected').expect(200);
    expect(await settings()).toMatchObject({ enabled: true, pausedByNetport: false });
    mock.push(() => ({ content: [text('Hello')], stop_reason: 'end_turn' }));
    await ctx.app.get(AssistantService).oneShot(isps[0].t.tenantId, 's', 'p');
    expect(mock.requests).toHaveLength(1);
    expect(await chat(0)).toMatchObject({ assistantOn: true });
  });
});
