import type Anthropic from '@anthropic-ai/sdk';
import { AI_PROVIDERS } from './ai-providers';
import { chunkText, cleanText, htmlToText, sniffDocument } from './knowledge-extract';
import { fromChatResponse, safeToolId, toChatMessages, toChatTools } from './openai-compat.provider';

describe('OpenAI-compatible adapter', () => {
  const history: Anthropic.Beta.BetaMessageParam[] = [
    { role: 'user', content: [{ type: 'text', text: 'my net is down' }] },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '', signature: 'sig' } as unknown as Anthropic.Beta.BetaContentBlockParam,
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', id: 'toolu_1', name: 'identify_customer', input: { account_number: null, code: null } },
      ],
    },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"identified":true}' }, { type: 'text', text: 'ok' }] },
  ];

  it('turns our history into chat messages: system first, tool results right after the call, thinking dropped', () => {
    const m = toChatMessages('SYSTEM', history);
    expect(m).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: 'my net is down' },
      {
        role: 'assistant',
        content: 'Let me check.',
        tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'identify_customer', arguments: '{"account_number":null,"code":null}' } }],
      },
      { role: 'tool', tool_call_id: 'toolu_1', content: '{"identified":true}' },
      { role: 'user', content: 'ok' },
    ]);
  });

  it('marks failed tool results so the model knows', () => {
    const m = toChatMessages('S', [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'nope', is_error: true }] }]);
    expect(m[1]).toEqual({ role: 'tool', tool_call_id: 'x', content: 'ERROR: nope' });
  });

  it('maps tools to functions with the same JSON schema', () => {
    const t = toChatTools([{ name: 'get_account_status', description: 'd', input_schema: { type: 'object', properties: {} } }]);
    expect(t).toEqual([{ type: 'function', function: { name: 'get_account_status', description: 'd', parameters: { type: 'object', properties: {} } } }]);
  });

  it('reads a tool-call reply, with safe ids and cached tokens split out', () => {
    const r = fromChatResponse(
      {
        model: 'gpt-x',
        choices: [{ finish_reason: 'stop', message: { content: null, tool_calls: [{ id: 'call:abc/1', type: 'function', function: { name: 'run_diagnostics', arguments: '{}' } }] } }],
        usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 600 } },
      },
      'gpt-x',
    );
    expect(r.stop_reason).toBe('tool_use');
    expect(r.content).toEqual([{ type: 'tool_use', id: 'callabc1', name: 'run_diagnostics', input: {} }]);
    expect(r.usage).toMatchObject({ input_tokens: 400, cache_read_input_tokens: 600, output_tokens: 50 });
  });

  it('keeps broken tool arguments visible instead of crashing', () => {
    const r = fromChatResponse({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ function: { name: 'create_ticket', arguments: '{bad' } }] } }] }, 'm');
    expect(r.content[0]).toMatchObject({ type: 'tool_use', name: 'create_ticket', input: { _unparsed: '{bad' } });
    expect((r.content[0] as { id: string }).id).toMatch(/^call_0_/);
  });

  it('maps stops: text, length, content filter and refusals', () => {
    expect(fromChatResponse({ choices: [{ finish_reason: 'stop', message: { content: ' Hi ' } }] }, 'm')).toMatchObject({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Hi' }] });
    expect(fromChatResponse({ choices: [{ finish_reason: 'length', message: { content: 'x' } }] }, 'm').stop_reason).toBe('max_tokens');
    expect(fromChatResponse({ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }, 'm').stop_reason).toBe('refusal');
    expect(fromChatResponse({ choices: [{ finish_reason: 'stop', message: { content: '', refusal: 'no' } }] }, 'm').stop_reason).toBe('refusal');
    expect(() => fromChatResponse({ choices: [] }, 'm')).toThrow();
  });

  it('makes ids that Anthropic will accept on replay', () => {
    expect(safeToolId('call_ABC-12', 0)).toBe('call_ABC-12');
    expect(safeToolId('a.b:c', 0)).toBe('abc');
    expect(safeToolId(undefined, 3)).toMatch(/^call_3_[a-z0-9]+$/);
  });

  it('sends keys only to fixed https provider addresses', () => {
    for (const p of Object.values(AI_PROVIDERS)) if (p.baseUrl) expect(p.baseUrl).toMatch(/^https:\/\/[a-z.]+\.(com|ai|x\.ai)\b/);
    expect(AI_PROVIDERS.anthropic.keyPattern.test('sk-ant-api03-abcdefghijklmnopqrstuvwxyz')).toBe(true); // security-check: a made-up key for this test
    expect(AI_PROVIDERS.openai.keyPattern.test('sk-ant-api03-abcdefghijklmnopqrstuvwxyz')).toBe(true); // security-check: a made-up key for this test
    expect(AI_PROVIDERS.xai.keyPattern.test('sk-abcdefghijklmnopqrstuvwxyz')).toBe(false);
  });
});

describe('knowledge text handling', () => {
  it('cleans and chunks on paragraphs without losing text', () => {
    const paras = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ${'word '.repeat(40)}`.trim());
    const chunks = chunkText(paras.join('\n\n'), 600);
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.every((c) => c.length <= 600)).toBe(true);
    expect(chunks.join('\n\n').replace(/\s+/g, ' ')).toBe(paras.join(' ').replace(/\s+/g, ' '));
    expect(cleanText('a\u0000b \t c\r\n\n\n\nd')).toBe('a b c\n\nd');
  });

  it('splits a single very long paragraph', () => {
    const long = 'This is a sentence. '.repeat(300);
    const chunks = chunkText(long, 500);
    expect(chunks.length).toBeGreaterThan(10);
    expect(chunks.every((c) => c.length <= 500)).toBe(true);
  });

  it('reads web pages without scripts, menus or entities', () => {
    const p = htmlToText(
      '<html><head><title>Fast &amp; Net</title><script>evil()</script><style>.x{}</style></head><body><nav>Home | About</nav><h1>Packages</h1><ul><li>10 Mbps &ndash; KES 2,000</li><li>20&nbsp;Mbps</li></ul><p>Call&#32;us</p></body></html>',
    );
    expect(p.title).toBe('Fast & Net');
    expect(p.text).toContain('Packages');
    expect(p.text).toContain('• 10 Mbps – KES 2,000');
    expect(p.text).toContain('Call us');
    expect(p.text).not.toMatch(/evil|Home \| About|\.x\{/);
  });

  it('decides file type by content, not just the name', () => {
    expect(sniffDocument('price.pdf', Buffer.from('%PDF-1.7 ...'))).toBe('pdf');
    expect(sniffDocument('renamed.txt', Buffer.from('%PDF-1.4'))).toBe('pdf');
    expect(sniffDocument('faq.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]))).toBe('docx');
    expect(() => sniffDocument('sheet.xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]))).toThrow(/Word/);
    expect(sniffDocument('faq.md', Buffer.from('# FAQ'))).toBe('text');
    expect(() => sniffDocument('bin.txt', Buffer.from([0x41, 0x00, 0x42]))).toThrow(/plain text/);
    expect(() => sniffDocument('virus.exe', Buffer.from('MZ'))).toThrow();
  });
});
