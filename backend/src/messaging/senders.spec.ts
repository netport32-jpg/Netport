import axios from 'axios';
import nodemailer from 'nodemailer';
import { env } from '../config/env';
import { asciiName, cleanName, EmailQuotaError, platformFrom, ResendEmail, SmtpEmail } from './senders';

const ISP = '11111111-1111-4111-8111-111111111111';
const mail = { to: 'jane@example.test', subject: 'Your\r\nBcc: x@evil.test receipt', text: 'Hello', fromName: 'Wi-Fi "Café" <boss@evil.test>', replyTo: 'help@isp.example', key: 'dunning:1:jane@example.test', tenantId: ISP };

describe('email senders', () => {
  beforeEach(() => Object.assign(env, { EMAIL_FROM: 'NetPort <no-reply@mail.example>', RESEND_API_KEY: 're_test_key', SMTP_HOST: 'smtp.gmail.test' }));
  afterEach(() => jest.restoreAllMocks());

  it('reads EMAIL_FROM with and without a name', () => {
    expect(platformFrom()).toEqual({ name: 'NetPort', address: 'no-reply@mail.example' });
    env.EMAIL_FROM = 'no-reply@mail.example';
    expect(platformFrom()).toEqual({ name: '', address: 'no-reply@mail.example' });
  });

  it('keeps a sender name from posing as another address or adding a header', () => {
    expect(cleanName('Acme\r\nBcc: a@b.c')).toBe('Acme Bcc a b.c');
    expect(cleanName('NetPort <security@bank.example>')).toBe('NetPort security bank.example');
    expect(asciiName('Café Über')).toBe('Cafe Uber');
    expect(asciiName('光')).toBe('');
  });

  describe('by SMTP', () => {
    const sent = async (msg: Parameters<SmtpEmail['send']>[0]) => {
      const real = nodemailer.createTransport.bind(nodemailer);
      let raw = '';
      const stream = real({ streamTransport: true, buffer: true });
      jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
        sendMail: async (m: object) => {
          const r = await stream.sendMail(m);
          raw = (r.message as unknown as Buffer).toString();
        },
      } as never);
      await new SmtpEmail().send(msg);
      return raw;
    };

    it('sends from our address with the ISP name, both parts, and one recipient', async () => {
      const raw = await sent(mail);
      expect(raw).toMatch(/^From: .*<no-reply@mail\.example>/m);
      expect(raw).toMatch(/^Reply-To: help@isp\.example/m);
      expect(raw).toMatch(/^To: jane@example\.test/m);
      expect(raw).not.toMatch(/^Bcc:/m);
      expect(raw).toContain('text/plain');
      expect(raw).toContain('text/html');
      expect(raw).not.toContain('Resend-Idempotency-Key');
    });

    it('stays as it was for mail without a sender name', async () => {
      const raw = await sent({ to: 'a@example.test', subject: 'x', text: 'y' });
      expect(raw).toMatch(/^From: NetPort <no-reply@mail\.example>/m);
      expect(raw).not.toMatch(/^Reply-To:/m);
    });

    it('gives Resend a key for repeats when it is the mail server', async () => {
      env.SMTP_HOST = 'smtp.resend.com';
      expect(await sent(mail)).toMatch(/^Resend-Idempotency-Key: netport-[0-9a-f]{40}/m);
    });
  });

  describe('by the Resend API', () => {
    const answer = (status: number, data: object) => ({ status, data }) as never;

    it('sends what the documentation asks for', async () => {
      const post = jest.spyOn(axios, 'post').mockResolvedValue(answer(200, { id: 'e-1' }));
      expect(await new ResendEmail().send(mail)).toEqual({ providerMessageId: 'e-1' });
      const [url, body, config] = post.mock.calls[0] as unknown as [string, Record<string, unknown>, { headers: Record<string, string> }];
      expect(url).toBe('https://api.resend.com/emails');
      expect(body).toMatchObject({ from: '"Wi-Fi Cafe boss evil.test" <no-reply@mail.example>', to: ['jane@example.test'], subject: 'Your Bcc: x@evil.test receipt', reply_to: 'help@isp.example', tags: [{ name: 'tenant', value: ISP }], text: 'Hello' });
      expect(config.headers.Authorization).toBe('Bearer re_test_key');
      // The same for every try, short enough, and without the address in it.
      expect(config.headers['Idempotency-Key']).toMatch(/^netport-[0-9a-f]{40}$/);
    });

    it('tells a used-up limit apart, tries again when too fast, and takes a known repeat as sent', async () => {
      const post = jest.spyOn(axios, 'post').mockResolvedValue(answer(429, { name: 'daily_quota_exceeded' }));
      await expect(new ResendEmail().send(mail)).rejects.toBeInstanceOf(EmailQuotaError);
      expect(post).toHaveBeenCalledTimes(1);
      post.mockResolvedValueOnce(answer(429, { name: 'rate_limit_exceeded' })).mockResolvedValueOnce(answer(200, { id: 'e-2' }));
      expect(await new ResendEmail().send(mail)).toEqual({ providerMessageId: 'e-2' });
      post.mockResolvedValue(answer(409, { name: 'invalid_idempotent_request' }));
      expect(await new ResendEmail().send(mail)).toEqual({});
    });

    it('never puts the key or the address in an error', async () => {
      const post = jest.spyOn(axios, 'post').mockResolvedValue(answer(403, { name: 'validation_error', message: 'Not allowed to send to jane@example.test' }));
      const refused = await new ResendEmail().send(mail).catch((e: Error) => e);
      post.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ECONNABORTED', config: { headers: { Authorization: 'Bearer re_test_key' } } }));
      const away = await new ResendEmail().send(mail).catch((e: Error) => e);
      for (const e of [refused, away]) {
        expect(e).toBeInstanceOf(Error);
        expect(JSON.stringify([e, (e as Error).message])).not.toMatch(/re_test_key|jane@/);
      }
    });
  });
});
