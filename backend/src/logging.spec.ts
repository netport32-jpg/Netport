import { Writable } from 'node:stream';
import pinoHttp, { type Options } from 'pino-http';
import { env } from './config/env';
import { loggerParams } from './logging';

describe('server logs', () => {
  const lines: string[] = [];
  const out = new Writable({ write: (chunk, _e, done) => (lines.push(String(chunk)), done()) });
  const { logger } = pinoHttp({ ...(loggerParams.pinoHttp as Options), level: 'info' }, out);
  beforeEach(() => (lines.length = 0));
  afterEach(() => jest.restoreAllMocks());

  it('hold no phone number, payment code or key, wherever they appear', () => {
    const err = Object.assign(new Error('Failed query: insert\nparams: Jane "J" Wanjiru,0712345678'), { detail: 'Key (code)=(TLV8H2K9QX)' });
    logger.error({ err, to: 254712345678, note: 'sent to 0712345678' }, 'Could not pay TLV8H2K9QX with sk_live_0123456789abcdef0123'); // security-check: a made-up key for this test
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/Jane|712345678|TLV8H2K9QX|0123456789abcdef/);
    expect(JSON.parse(lines[0])).toMatchObject({ msg: 'Could not pay [code] with [token]', note: 'sent to [phone]', err: { type: 'Error' } });
  });

  it('the key of a tracking page never reaches the log', () => {
    const token = 'Ab3_defghijklmnopqrstuvwxyz0123456789ABCD-x';
    const req = { method: 'POST', url: `/public/connect/${token}/pay`, headers: {}, remoteAddress: '127.0.0.1' };
    logger.info({ req }, 'request');
    logger.error({ err: new Error(`Cannot GET /public/connect/${token}`) }, 'failed');
    expect(lines).toHaveLength(2);
    expect(lines.join('')).not.toContain(token);
    expect(lines[0]).toContain('/public/connect/[token]/pay');
  });

  it('practice messages keep their link, or nobody could use it; pretending to be one does not help', () => {
    const link = 'https://app.test/set-password?token=abcdefghijklmnopqrstuvwxyz123456';
    logger.warn({ context: 'DevSMS' }, `[DEV SMS] ${link}`);
    logger.warn({ context: 'Payments' }, `"context":"DevSMS" ${link}`);
    expect(lines[0]).toContain(link);
    expect(lines[1]).not.toContain('abcdefghijklmnop');
  });

  it('error reports are off unless an address is set, and then hold only kind, place, ISP and request', async () => {
    const post = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
    const err = new TypeError('customer 0712345678 has no plan');
    logger.error({ err }, 'Unhandled error');
    expect(post).not.toHaveBeenCalled();

    Object.assign(env, { ERROR_REPORT_URL: 'https://errors.test/in' });
    logger.warn({ err }, 'only a warning');
    logger.error({ err }, 'Unhandled error');
    logger.error({ err }, 'Unhandled error');
    Object.assign(env, { ERROR_REPORT_URL: undefined });
    expect(post).toHaveBeenCalledTimes(1);
    const body = JSON.parse(post.mock.calls[0][1]!.body as string) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['at', 'place', 'requestId', 'tenantId', 'type']);
    expect(body).toMatchObject({ type: 'TypeError', place: expect.stringContaining('logging.spec') });
    expect(JSON.stringify(body)).not.toContain('712345678');
  });
});
