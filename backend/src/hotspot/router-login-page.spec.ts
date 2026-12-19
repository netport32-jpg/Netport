import { runInNewContext } from 'node:vm';
import { routerLoginPage } from './router-login-page';

describe('router login page', () => {
  const page = routerLoginPage('https://portal.example.com/', '6f1c8f7e-0000-4000-8000-000000000001');

  it('carries the MikroTik variables to the hosted portal', () => {
    expect(page).toContain('https://portal.example.com/hotspot/6f1c8f7e-0000-4000-8000-000000000001?mac=$(mac-esc)&ip=$(ip)&login=$(link-login-only-esc)');
    expect(page).toContain('http-equiv="refresh"');
  });

  it('hex-encodes the CHAP values the router writes as octal escapes', () => {
    // What RouterOS serves: chap-id \357, challenge \001\002\377 (as octal escapes in the JS literal).
    const served = page.replace('$(chap-id)', '\\357').replace('$(chap-challenge)', '\\001\\002\\377');
    const script = served.slice(served.indexOf('<script>') + 8, served.indexOf('</script>'));
    let target = '';
    runInNewContext(script, { location: { replace: (u: string) => (target = u) } });
    expect(target).toMatch(/&cid=ef&cch=0102ff$/);
  });

  it('falls back to a plain redirect when the router offers no CHAP', () => {
    const served = page.replace('$(chap-id)', '').replace('$(chap-challenge)', '');
    const script = served.slice(served.indexOf('<script>') + 8, served.indexOf('</script>'));
    let target = '';
    runInNewContext(script, { location: { replace: (u: string) => (target = u) } });
    expect(target).not.toContain('cid=');
  });
});
