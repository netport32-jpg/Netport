import { renderEmailHtml } from './email-html';

describe('renderEmailHtml', () => {
  const verify =
    'Welcome to NetPort!\n\nConfirm your email address to activate Acme:\nhttps://app.example.com/auth/verify-email?token=a_b-c\n\nThis link expires in 72 hours.';

  it('turns a link on its own line into a labelled button with a copyable fallback', () => {
    const html = renderEmailHtml(verify, 'Verify email');
    expect(html).toContain('>Verify email</a>');
    expect(html.match(/href="https:\/\/app\.example\.com\/auth\/verify-email\?token=a_b-c"/g)).toHaveLength(2);
    expect(html).toContain("If the button doesn't work");
  });

  it('labels later lone links generically and keeps inline links as links', () => {
    const html = renderEmailHtml('Set it:\nhttps://a.example/x\n\nThen sign in at:\nhttps://a.example/y\n\nOpen the job: https://a.example/z', 'Accept invite');
    expect(html).toContain('>Accept invite</a>');
    expect(html).toContain('>Open link</a>');
    expect(html).toContain('Open the job: <a href="https://a.example/z"');
  });

  it('escapes markup in the text', () => {
    const html = renderEmailHtml('Hi <script>alert(1)</script> & "you"');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp; &quot;you&quot;');
  });

  it('does not let a crafted URL break out of the href attribute', () => {
    const html = renderEmailHtml('https://a.example/?q=1&x=<b>');
    expect(html).not.toContain('<b>');
  });
});

describe('renderEmailHtml with a label per button', () => {
  it('labels each button in order and falls back to "Open link"', () => {
    const html = renderEmailHtml('a\nhttps://x.test/1\nb\nhttps://x.test/2\nc\nhttps://x.test/3', ['Accept invite', 'Sign in']);
    expect(html.indexOf('Accept invite')).toBeLessThan(html.indexOf('Sign in'));
    expect(html).toContain('Open link');
  });
});
