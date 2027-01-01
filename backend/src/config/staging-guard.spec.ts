import net from 'node:net';
import axios from 'axios';
import { SmsGatewayClient } from '../messaging/gateways/gateway.client';
import { AfricasTalkingSms, ResendEmail, SmtpEmail } from '../messaging/senders';
import { GraphClient } from '../whatsapp/graph.client';
import { dialog360, twilioWa } from '../whatsapp/providers';
import { env } from './env';
import { installStagingGuard, refuseLiveAccounts, StagingRefusal } from './staging-guard';

/** The blocks of a staging copy. No request leaves this test: each must be refused before it connects. */
describe('staging guard', () => {
  const connect = jest.fn();
  const realConnect = net.Socket.prototype.connect;
  const refused = (work: () => Promise<unknown>) => expect(work()).rejects.toThrow('Staging');

  beforeAll(() => {
    net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
      connect(...args);
      process.nextTick(() => this.destroy(new Error('connected')));
      return this;
    };
    Object.assign(env, { STAGING_ALLOWED_RECIPIENTS: ['+254 700 000 001', 'Owner@Ops.test'], STAGING_ALLOWED_HOSTS: ['graph.facebook.com', 'waba-v2.360dialog.io', 'api.twilio.com', 'sms.test'], AT_USERNAME: 'sandbox', AT_API_KEY: 'k', AT_SANDBOX: true });
    installStagingGuard();
  });
  afterAll(() => (net.Socket.prototype.connect = realConnect));
  beforeEach(() => connect.mockClear());

  it.each([
    ['SMS', () => new AfricasTalkingSms().send({ to: '254711111111', message: 'x' })],
    ['email', () => new SmtpEmail().send({ to: 'customer@isp.test', subject: 'x', text: 'x' })],
    ['email by Resend', () => new ResendEmail().send({ to: 'customer@isp.test', subject: 'x', text: 'x' })],
    ['SMS connector', () => new SmsGatewayClient().send({} as never, { to: '0711111111' } as never)],
    ['WhatsApp text', () => new GraphClient().sendText('1', 't', '254711111111', 'x')],
    ['WhatsApp template', () => new GraphClient().sendTemplate('1', 't', '254711111111', {})],
    ['WhatsApp buttons', () => new GraphClient().sendInteractive('1', 't', '254711111111', {})],
    ['360dialog text', () => dialog360.sendText('k', '254711111111', 'x')],
    ['360dialog template', () => dialog360.sendTemplate('k', '254711111111', {})],
    ['360dialog buttons', () => dialog360.sendInteractive('k', '254711111111', {})],
    ['Twilio text', () => twilioWa.sendText('s', 't', '1', '254711111111', 'x')],
    ['Twilio template', () => twilioWa.sendContent('s', 't', '1', '254711111111', 'c', [])],
  ])('refuses a real person: %s', async (_name, send) => {
    await refused(send);
    expect(connect).not.toHaveBeenCalled();
  });

  it('lets a listed number and address through', async () => {
    await expect(new GraphClient().sendText('1', 't', '254700000001', 'x')).rejects.toThrow('connected');
    await expect(new AfricasTalkingSms().send({ to: '0700000001', message: 'x' })).rejects.toThrow('connected');
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('refuses the live M-Pesa server and every server not on the list, however it is called', async () => {
    await refused(() => axios.get('https://api.safaricom.co.ke/oauth/v1/generate'));
    const cause = await fetch('https://hub.live.test/peers').catch((err: Error) => (err.cause as Error).message);
    expect(cause).toContain('Staging refused a connection to hub.live.test');
    const sockets = [net.connect({ host: 'example.com', port: 443 }), net.connect(443, 'example.com')];
    const errors = await Promise.all(sockets.map((socket) => new Promise((done) => socket.once('error', done))));
    for (const err of errors) expect(err).toBeInstanceOf(StagingRefusal);
    expect(connect).not.toHaveBeenCalled();
    await expect(axios.get('https://sandbox.safaricom.co.ke/oauth/v1/generate')).rejects.toThrow('connected');
  });

  it('refuses a live payment key, also one saved earlier', async () => {
    const client = axios.create({ baseURL: 'https://api.paystack.co' });
    await refused(() => client.get('/balance', { headers: { Authorization: 'Bearer sk_live_0123456789abcdef' } })); // security-check: a made-up key for this test
    expect(connect).not.toHaveBeenCalled();
    await expect(client.get('/balance', { headers: { Authorization: 'Bearer sk_test_0123456789abcdef' } })).rejects.toThrow('connected');
  });

  it.each([
    ['production M-Pesa', { type: 'till', environment: 'production' }, false],
    ['an M-Pesa account that does not say sandbox', { type: 'till', consumerKey: 'x' }, false],
    ['a live key', { type: 'paystack', environment: 'sandbox', paystackSecretKey: 'sk_live_0123456789abcdef' }, false], // security-check: a made-up key for this test
    ['a gateway in live mode', { config: { mode: 'live' }, secrets: {} }, false],
    ['a sandbox account', { type: 'till', environment: 'sandbox', consumerKey: 'x' }, true],
    ['a test key', { secrets: { secretKey: 'sk_test_0123456789abcdef' } }, true],
  ])('saving %s', (_name, body, allowed) => {
    const next = jest.fn();
    refuseLiveAccounts({ method: 'POST', path: 'type' in body ? '/tenant/collection-accounts' : '/tenant/payment-gateways/stripe', body } as never, {} as never, next);
    expect(next.mock.calls[0][0] === undefined).toBe(allowed);
  });
});
