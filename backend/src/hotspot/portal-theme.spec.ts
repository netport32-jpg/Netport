import { contrast, DEFAULT_PORTAL_THEME, onColor, portalThemeSchema, TEMPLATES } from './portal-theme';

describe('portal themes', () => {
  it('every template is itself a valid theme', () => {
    for (const t of Object.values(TEMPLATES)) expect(portalThemeSchema.safeParse(t.theme).success).toBe(true);
  });

  it('rejects unreadable colours and script-ish URLs', () => {
    const bad = portalThemeSchema.safeParse({ ...DEFAULT_PORTAL_THEME, colors: { ...DEFAULT_PORTAL_THEME.colors, text: '#EEEEEE' } });
    expect(bad.success).toBe(false);
    for (const url of ['javascript:alert(1)', 'http://example.com/x.png', 'https://user:pw@example.com/x.png']) {
      expect(portalThemeSchema.safeParse({ ...DEFAULT_PORTAL_THEME, logoUrl: url }).success).toBe(false);
    }
  });

  it('keeps the packages block and each block once', () => {
    const hidden = DEFAULT_PORTAL_THEME.blocks.map((b) => (b.id === 'packages' ? { ...b, enabled: false } : b));
    expect(portalThemeSchema.safeParse({ ...DEFAULT_PORTAL_THEME, blocks: hidden }).success).toBe(false);
    const dup = [...DEFAULT_PORTAL_THEME.blocks.slice(0, -1), DEFAULT_PORTAL_THEME.blocks[0]];
    expect(portalThemeSchema.safeParse({ ...DEFAULT_PORTAL_THEME, blocks: dup }).success).toBe(false);
  });

  it('computes WCAG contrast and picks readable button text', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 0);
    expect(onColor('#FACC15')).toBe('#111111');
    expect(onColor('#0F766E')).toBe('#FFFFFF');
  });
});
