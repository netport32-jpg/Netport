import { AssistantService } from '../src/assistant/assistant.service';
import { AssistantCreditsService } from '../src/assistant/credits.service';
import { env } from '../src/config/env';
import { QUEUES } from '../src/queues/queue.service';
import { MockAgentProvider, text, toolUse } from '../src/assistant/mock.provider';
import { auth, createCustomer, createTestContext, setupTenant, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

/** Assistant knowledge base, other AI providers, and AI report summaries. */
describe('Assistant knowledge and providers (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let mock: MockAgentProvider;

  beforeAll(async () => {
    ctx = await createTestContext();
    mock = ctx.app.get(MockAgentProvider);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    await ctx.http().patch('/assistant/settings').set(auth(a.ownerToken)).send({ enabled: true }).expect(200);
    await ctx.app.get(AssistantCreditsService).adjust(a.tenantId, 50_000, 'topup', null, 'test');
  });
  afterAll(() => ctx.close());
  beforeEach(() => mock.reset());

  it('learns from pasted text and uploaded files, and finds the right piece', async () => {
    await ctx
      .http()
      .post('/assistant/knowledge/text')
      .set(auth(a.ownerToken))
      .send({ title: 'Packages', body: 'Home packages: 10 Mbps costs KES 2,000 a month. 20 Mbps costs KES 3,000 a month.\n\nInstallation is free in Ruaka and Kiambu.' })
      .expect(201);
    const up = await ctx
      .http()
      .post('/assistant/knowledge/file')
      .set(auth(a.ownerToken))
      .attach('file', Buffer.from('# Opening hours\n\nOur office in Ruaka opens Monday to Saturday, 8am to 6pm.'), 'hours.md')
      .expect(201);
    expect(up.body).toMatchObject({ kind: 'file', title: 'hours', status: 'ready' });

    const bad = await ctx.http().post('/assistant/knowledge/file').set(auth(a.ownerToken)).attach('file', Buffer.from('MZ\u0000\u0000'), 'tool.exe');
    expect({ status: bad.status, error: bad.body.error }).toEqual({ status: 422, error: 'KNOWLEDGE_UNREADABLE' });

    const hit = await ctx.http().post('/assistant/knowledge/search').set(auth(a.ownerToken)).send({ query: 'how much is the 20 Mbps package' }).expect(201);
    expect(hit.body[0]).toMatchObject({ title: 'Packages' });
    expect(hit.body[0].content).toContain('KES 3,000');
    const hours = await ctx.http().post('/assistant/knowledge/search').set(auth(a.ownerToken)).send({ query: 'when are you open?' }).expect(201);
    expect(hours.body[0].title).toBe('hours');

    // Another ISP sees none of it.
    const other = await ctx.http().post('/assistant/knowledge/search').set(auth(b.ownerToken)).send({ query: '20 Mbps package' }).expect(201);
    expect(other.body).toEqual([]);
    expect((await ctx.http().get('/assistant/knowledge').set(auth(b.ownerToken)).expect(200)).body.sources).toEqual([]);
  });

  it('refuses web addresses on private networks', async () => {
    const prev = env.OUTBOUND_ALLOW_PRIVATE;
    Object.assign(env, { OUTBOUND_ALLOW_PRIVATE: false });
    try {
      const r = await ctx.http().post('/assistant/knowledge/url').set(auth(a.ownerToken)).send({ url: 'https://127.0.0.1/admin' });
      expect({ status: r.status, error: r.body.error }).toEqual({ status: 422, error: 'KNOWLEDGE_UNREADABLE' });
      const r2 = await ctx.http().post('/assistant/knowledge/url').set(auth(a.ownerToken)).send({ url: 'http://example.com/' });
      expect(r2.status).toBe(422);
    } finally {
      Object.assign(env, { OUTBOUND_ALLOW_PRIVATE: prev });
    }
  });

  it('answers a general question from the knowledge base without asking who the customer is', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const token = await subscriberLogin(ctx, a, c.phone);
    mock.push(
      () => ({ content: [toolUse('search_knowledge', { query: 'price 20 Mbps' })], stop_reason: 'tool_use' }),
      (req) => {
        const last = JSON.stringify(req.messages[req.messages.length - 1]);
        return { content: [text(last.includes('KES 3,000') ? '20 Mbps is KES 3,000 a month.' : 'not found')], stop_reason: 'end_turn' };
      },
    );
    await ctx.http().post('/me/assistant/messages').set(auth(token)).send({ text: 'bei ya 20 Mbps ni ngapi?' }).expect(201);
    for (const j of ctx.queue.take(QUEUES.assistant, 'reply')) {
      const d = j.data as { tenantId: string; conversationId: string };
      await ctx.app.get(AssistantService).processConversation(d.tenantId, d.conversationId);
    }
    const chat = await ctx.http().get('/me/assistant').set(auth(token)).expect(200);
    expect(chat.body.messages.map((m: { body: string }) => m.body)).toContain('20 Mbps is KES 3,000 a month.');
    expect(mock.requests[0].system).toContain('search_knowledge');
  });

  it('lets an ISP bring a key for another provider, checked against that provider', async () => {
    const set = (body: Record<string, unknown>) => ctx.http().patch('/assistant/settings').set(auth(a.ownerToken)).send(body);
    const wrong = await set({ byoProvider: 'xai', keyMode: 'byo', byoKey: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123' }); // security-check: a made-up key for this test
    expect({ status: wrong.status, error: wrong.body.error }).toEqual({ status: 422, error: 'BYO_KEY_INVALID' });

    const ok = await set({ byoProvider: 'openai', keyMode: 'byo', byoKey: 'sk-proj-abcdefghijklmnopqrstuvwxyz0123' }).expect(200); // security-check: a made-up key for this test
    expect(ok.body).toMatchObject({ byoProvider: 'openai', keyMode: 'byo', byoKeySet: true, byoModel: 'gpt-5-mini', model: 'gpt-5-mini' });
    expect(JSON.stringify(ok.body)).not.toContain('abcdefghijklmnop');
    expect(ok.body.providers.map((p: { id: string }) => p.id)).toEqual(['anthropic', 'openai', 'gemini', 'xai', 'deepseek', 'mistral', 'openrouter']);

    await set({ byoModel: 'gpt-5' }).expect(200);
    expect((await set({ byoModel: 'bad model; drop' })).body.error).toBe('MODEL_NOT_ELIGIBLE');

    // Switching provider forgets the old key: a key only ever goes to its own provider.
    const sw = await set({ byoProvider: 'gemini' });
    expect({ status: sw.status, error: sw.body.error }).toEqual({ status: 422, error: 'BYO_KEY_REQUIRED' });
    await set({ keyMode: 'managed', byoProvider: 'anthropic', byoModel: null }).expect(200);
  });

  it('summarises the business report with AI using totals only, paid from credits', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    await ctx.admin.query(
      `insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, credited_at) values ($1, $2, 'mpesa', 'c2b', 'success', 2500, 2500, now())`,
      [a.tenantId, c.id],
    );
    const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    mock.push(() => ({ content: [text('• Money in was KES 2,500.')], stop_reason: 'end_turn' }));
    const before = await ctx.app.get(AssistantCreditsService).balance(a.tenantId);
    const r = await ctx.http().post('/analytics/insights').set(auth(a.ownerToken)).send({ from: today, to: today }).expect(201);
    expect(r.body.text).toBe('• Money in was KES 2,500.');
    const sent = JSON.stringify(mock.requests[0].messages);
    expect(sent).toContain('2500');
    expect(sent).not.toContain(c.phone.slice(-9));
    expect(sent).not.toContain('Jane');
    const after = await ctx.app.get(AssistantCreditsService).balance(a.tenantId);
    expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));

    // No credits and no key: a clear message, no model call.
    mock.reset();
    const none = await ctx.http().post('/analytics/insights').set(auth(b.ownerToken)).send({ from: today, to: today });
    expect({ status: none.status, error: none.body.error }).toEqual({ status: 422, error: 'NO_AI_CREDITS' });
    expect(mock.requests).toHaveLength(0);
  });
});
