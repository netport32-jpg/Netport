import { WA_PRESETS, WA_SAMPLE, checkWaBody, renderWa, waTemplateName, waValues } from './wa-templates';

describe('WhatsApp templates', () => {
  it('every preset is valid in both languages', () => {
    for (const p of WA_PRESETS) for (const lang of ['en', 'sw'] as const) expect(checkWaBody(p.body[lang], p.params)).toBeNull();
  });
  it('catches bad placeholders', () => {
    expect(checkWaBody('Hi {{1}} and {{3}}.', ['name', 'plan'])).toMatch(/\{\{1\}\} to \{\{2\}\}/);
    expect(checkWaBody('Hi {{1}} {{1}}.', ['name', 'plan'])).toMatch(/once/);
    expect(checkWaBody('{{1}}, hello', ['name'])).toMatch(/starts or ends/);
  });
  it('names and fills templates', () => {
    expect(waTemplateName('renewal_reminder_3d')).toBe('np_renewal_reminder_3d');
    const p = WA_PRESETS[0];
    expect(renderWa(p.body.en, waValues(p.params, WA_SAMPLE))).toContain('KES 2,500');
    expect(waValues(['name', 'paybill'], { name: 'Ann' })).toEqual(['Ann', '-']);
  });
});
