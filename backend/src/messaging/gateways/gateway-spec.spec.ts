import { dlrOutcome, httpSmsSpecSchema, judge, missingValues, phoneForms, readPath, renderRequest, type HttpSmsSpec, type SendVars } from './gateway-spec';
import { presetByKey, SMS_PRESETS, specFor } from './presets';
import { keywordOf } from './inbound-sms.service';
import { scrub } from './sms-gateways.service';

const vars = (over: Partial<SendVars> = {}): SendVars => ({
  to: '254712345678',
  message: 'Hello & welcome',
  sender: 'ACME',
  ref: 'ref-1',
  config: { partnerId: '123', username: 'acme' },
  secrets: { apiKey: 's3cret-key' },
  ...over,
});

describe('SMS connector spec (§18)', () => {
  it('formats phone numbers the ways providers ask for', () => {
    expect(phoneForms('254712345678')).toEqual({ to: '254712345678', to_e164: '+254712345678', to_local: '0712345678' });
  });

  it('renders a JSON body, form body and query with placeholders', () => {
    const json = renderRequest(presetByKey('celcom')!.spec, vars());
    expect(json.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(json.body!)).toEqual({ apikey: 's3cret-key', partnerID: '123', message: 'Hello & welcome', shortcode: 'ACME', mobile: '254712345678' });

    const form = renderRequest(presetByKey('africastalking')!.spec, vars({ sender: null }));
    expect(form.headers.apiKey).toBe('s3cret-key');
    // An empty optional field (no sender) is left out, not sent blank.
    expect(Object.fromEntries(new URLSearchParams(form.body))).toEqual({ username: 'acme', to: '+254712345678', message: 'Hello & welcome' });

    const get: HttpSmsSpec = { method: 'GET', url: 'https://sms.example.com/send', bodyFormat: 'none', query: { to: '{{to_local}}', text: '{{message}}', key: '{{secret.apiKey}}' } };
    const r = renderRequest(get, vars());
    expect(r.body).toBeUndefined();
    expect(new URL(r.url).searchParams.get('to')).toBe('0712345678');
    expect(new URL(r.url).searchParams.get('text')).toBe('Hello & welcome');
  });

  it('builds basic auth for Twilio and Vonage presets', () => {
    const r = renderRequest(presetByKey('vonage')!.spec, vars({ config: { apiKey: 'abc123' }, secrets: { apiSecret: 'xyz' } }));
    expect(r.headers.Authorization).toBe(`Basic ${Buffer.from('abc123:xyz').toString('base64')}`);
  });

  it('refuses to render a value it does not have, and header line breaks', () => {
    expect(() => renderRequest(presetByKey('celcom')!.spec, vars({ secrets: {} }))).toThrow(/secret\.apiKey/);
    const spec: HttpSmsSpec = { method: 'POST', url: 'https://x.example.com', headers: { 'X-Key': '{{config.k}}' }, bodyFormat: 'json', body: { to: '{{to}}', m: '{{message}}' } };
    expect(() => renderRequest(spec, vars({ config: { k: 'a\r\nHost: evil' } }))).toThrow(/line break/);
  });

  it('judges success by HTTP status and the provider word (both spellings of the Celcom key)', () => {
    // TextSMS documents the misspelt "respose-code"; Celcom/Advanta send either spelling.
    expect(judge(presetByKey('textsms')!.spec, 200, { responses: [{ 'respose-code': 200, messageid: 8290842 }] })).toMatchObject({ ok: true, providerMessageId: '8290842' });
    const spec = presetByKey('advanta')!.spec;
    expect(judge(spec, 200, { responses: [{ 'response-code': 200, messageid: 77 }] })).toEqual({ ok: true, providerMessageId: '77', reason: null });
    expect(judge(spec, 200, { responses: [{ 'respose-code': 200, messageid: 78 }] }).ok).toBe(true);
    expect(judge(spec, 200, { responses: [{ 'response-code': 1006 }] })).toMatchObject({ ok: false, reason: 'Provider said "1006"' });
    expect(judge(spec, 500, {})).toMatchObject({ ok: false, reason: 'HTTP 500' });
    const at = presetByKey('africastalking')!.spec;
    expect(judge(at, 201, { SMSMessageData: { Recipients: [{ status: 'Success', messageId: 'ATX' }] } })).toMatchObject({ ok: true, providerMessageId: 'ATX' });
    expect(judge(at, 201, { SMSMessageData: { Recipients: [{ status: 'InvalidPhoneNumber' }] } }).ok).toBe(false);
  });

  it('reads dotted paths into arrays and keys with dashes, and nothing from the prototype', () => {
    expect(readPath({ a: [{ 'b-c': 1 }] }, 'a.0.b-c')).toBe(1);
    expect(readPath({}, 'constructor')).toBeUndefined();
    expect(readPath({ a: 'x' }, 'a.length')).toBeUndefined();
  });

  it('validates generic connectors', () => {
    const ok = httpSmsSpecSchema.safeParse({ method: 'POST', url: 'https://api.example.com/sms', bodyFormat: 'json', body: { to: '{{to}}', text: '{{message}}', key: '{{secret.k}}' } });
    expect(ok.success).toBe(true);
    const noMessage = httpSmsSpecSchema.safeParse({ method: 'POST', url: 'https://api.example.com/sms', bodyFormat: 'json', body: { to: '{{to}}' } });
    expect(noMessage.success).toBe(false);
    const getWithBody = httpSmsSpecSchema.safeParse({ method: 'GET', url: 'https://a.example.com/?to={{to}}&m={{message}}', bodyFormat: 'json' });
    expect(getWithBody.success).toBe(false);
    const hostHeader = httpSmsSpecSchema.safeParse({ method: 'GET', url: 'https://a.example.com/?to={{to}}&m={{message}}', bodyFormat: 'none', headers: { Host: 'internal' } });
    expect(hostHeader.success).toBe(false);
    expect(missingValues(ok.success ? ok.data : (null as never), {}, [])).toEqual(['secret.k']);
    expect(missingValues(ok.success ? ok.data : (null as never), {}, ['k'])).toEqual([]);
  });

  it('maps delivery reports', () => {
    const spec = presetByKey('vonage')!.spec;
    expect(dlrOutcome(spec, 'delivered')).toBe('delivered');
    expect(dlrOutcome(spec, 'REJECTED')).toBe('failed');
    expect(dlrOutcome(spec, 'accepted')).toBe('pending');
  });

  it('ships only well-formed presets, each pointing at the docs it was checked against', () => {
    for (const p of SMS_PRESETS) {
      expect(httpSmsSpecSchema.safeParse(p.spec).success).toBe(true);
      expect(p.docsUrl).toMatch(/^https:\/\//);
      expect(p.spec.url).toMatch(/^https:\/\//);
      const secrets = p.fields.filter((f) => f.secret).map((f) => f.key);
      const config = Object.fromEntries(p.fields.filter((f) => !f.secret).map((f) => [f.key, 'v']));
      expect(missingValues(p.spec, config, secrets)).toEqual([]);
    }
    expect(() => specFor({ provider: 'nope', spec: null })).toThrow();
  });

  it('masks secrets echoed back by a provider and reads the reply keyword', () => {
    expect(scrub('{"error":"bad key s3cret-key"}', { apiKey: 's3cret-key' })).toBe('{"error":"bad key ••••"}');
    expect(keywordOf('  stop please')).toBe('STOP');
    expect(keywordOf('Acha!')).toBe('ACHA');
    expect(keywordOf('')).toBe('');
  });
});

describe('Kenyan presets added 2026-12-22', () => {
  it('Texin sends the key in the JSON body and treats success:true as accepted', () => {
    const r = renderRequest(presetByKey('texin')!.spec, vars());
    expect(JSON.parse(r.body!)).toEqual({ api_key: 's3cret-key', recipient: '254712345678', message: 'Hello & welcome', sender_id: 'ACME' });
    expect(judge(presetByKey('texin')!.spec, 200, { success: true, message_id: 'API-1' }).ok).toBe(true);
    expect(judge(presetByKey('texin')!.spec, 200, { success: false }).ok).toBe(false);
  });

  it('TalkSasa uses a bearer token and rejects status "error" on HTTP 200', () => {
    const spec = presetByKey('talksasa')!.spec;
    const r = renderRequest(spec, vars({ secrets: { apiToken: 'tok' } }));
    expect(r.headers.Authorization).toBe('Bearer tok');
    expect(judge(spec, 200, { status: 'error', message: 'Unauthenticated' }).ok).toBe(false);
    expect(judge(spec, 200, { status: 'success', data: { uid: 'u1' } })).toMatchObject({ ok: true, providerMessageId: 'u1' });
  });

  it('SMS Leopard sends recipients as an array and reads the first id', () => {
    const spec = presetByKey('smsleopard')!.spec;
    const r = renderRequest(spec, vars({ config: { apiKey: 'k' }, secrets: { apiSecret: 's' } }));
    expect(JSON.parse(r.body!).destination).toEqual([{ number: '254712345678' }]);
    expect(judge(spec, 201, { success: true, recipients: [{ id: 'abc', status: 'queued' }] })).toMatchObject({ ok: true, providerMessageId: 'abc' });
  });

  it('Mobile Sasa and Mobitech match their documented success codes', () => {
    expect(judge(presetByKey('mobilesasa')!.spec, 200, { status: true, responseCode: '0200', messageId: 'm1' })).toMatchObject({ ok: true, providerMessageId: 'm1' });
    expect(judge(presetByKey('mobilesasa')!.spec, 200, { status: false, responseCode: '0422' }).ok).toBe(false);
    expect(judge(presetByKey('mobitech')!.spec, 200, { status_code: '1000', message_id: '28451977' })).toMatchObject({ ok: true, providerMessageId: '28451977' });
    expect(judge(presetByKey('mobitech')!.spec, 200, { status_code: '1001' }).ok).toBe(false);
  });
});
