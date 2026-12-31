import { DEFAULT_MESSAGE_TEMPLATES, renderMessage } from './default-message-templates';

const all = { name: 'Jane', plan: 'Home 10', amount: '1,500', account: 'ISP1001', paybill: '400200', due_date: '2 Jan, 09:00', isp: 'Acme' } as const;

describe('renderMessage', () => {
  it('changes nothing when every value is known', () => {
    expect(renderMessage('Hi {{name}}, pay KES {{amount}} via Paybill {{paybill}}, account {{account}}.', all)).toBe('Hi Jane, pay KES 1,500 via Paybill 400200, account ISP1001.');
  });

  it('reads well when a value is missing', () => {
    expect(renderMessage('Hi {{name}}, pay KES {{amount}} via Paybill {{paybill}} account {{account}}. Thanks.', { ...all, paybill: '' })).toBe('Hi Jane, pay KES 1,500. Thanks.');
    expect(renderMessage('Renew {{plan}} for KES {{amount}} today.', { ...all, amount: '0' })).toBe('Renew Home 10 today.');
    expect(renderMessage('Hi {{name}}. Active until {{due_date}}.', { name: '  ' })).toBe('Hi there.');
  });

  it('never leaves a gap in a standard message, whichever values are missing', () => {
    for (const t of DEFAULT_MESSAGE_TEMPLATES) {
      for (const missing of [['paybill'], ['amount'], ['due_date'], ['name'], ['plan'], ['account'], Object.keys(all)]) {
        const vars = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, missing.includes(k) ? (k === 'amount' ? '0' : '') : v]));
        const text = renderMessage(t.body, vars);
        expect([t.eventKey, missing, text]).toEqual([t.eventKey, missing, expect.not.stringMatching(/\{\{|KES 0|KES\s*[.,)]|KES$|\(\s*\)|\b(?:for|via|until|on|account|Paybill|Hi|by|of)\s*[.,)]|your your|[ ]{2}/)]);
      }
    }
  });
});
