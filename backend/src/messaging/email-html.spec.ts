import { renderEmailHtml, renderEmailText, type EmailBrand } from './email-html';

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

describe('renderEmailHtml for a sender', () => {
  const brand: EmailBrand = { name: 'Acme <b>Net</b>', color: '#0F766E', logoUrl: 'https://api.example/public/uploads/a.png', netport: false, supportEmail: 'help@acme.example', supportPhone: '0700 000 001' };
  const trusted = (host: string) => host === 'acme.netport.example';

  it('shows the name in words, the logo, the colour and how to get help, all escaped', () => {
    const html = renderEmailHtml('Hello', 'Open', { brand, trusted });
    expect(html).toContain('Acme &lt;b&gt;Net&lt;/b&gt;');
    expect(html).not.toContain('<b>Net');
    expect(html).toContain('src="https://api.example/public/uploads/a.png"');
    expect(html).toContain('#0F766E');
    expect(html).toContain('0700 000 001 or help@acme.example');
    expect(renderEmailText('Hello', brand)).toContain('Need help? Contact 0700 000 001 or help@acme.example.');
  });

  it('makes one button, also from a line that ends in a link', () => {
    const html = renderEmailHtml('A job for you.\n\nOpen the job: https://acme.netport.example/jobs/1\nMap: https://acme.netport.example/map', 'Open', { brand, trusted });
    expect(html).toContain('>Open the job</a>');
    expect(html.match(/<td bgcolor=/g)).toHaveLength(1);
    expect(renderEmailHtml('a\nhttps://acme.netport.example/1\nb\nhttps://acme.netport.example/2', ['One', 'Two'], { brand, trusted }).match(/<td bgcolor=/g)).toHaveLength(1);
  });

  it('never makes a link of an address that a stranger typed', () => {
    const html = renderEmailHtml('New request from\nhttps://evil.example/login\nPay here: https://evil.example\nhttps://acme.netport.example@evil.example/x', 'Open', { brand, trusted });
    expect(html).not.toContain('href=');
    expect(html).toContain('https://evil.example/login');
  });

  it('ignores a colour that is not a colour', () => {
    expect(renderEmailHtml('x', 'Open', { brand: { ...brand, color: 'red;}</style>' }, trusted })).not.toContain('</style>');
  });
});
