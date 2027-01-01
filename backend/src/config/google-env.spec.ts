import { envSchema } from './env';

describe('Google sign-in settings', () => {
  const problems = (v: Record<string, string>) => {
    const r = envSchema.safeParse({ ...process.env, ...v });
    return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
  };
  const id = '123-abc.apps.googleusercontent.com';

  it('are both set or both left out', () => {
    expect(problems({})).toEqual([]);
    expect(problems({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' })).toEqual([]);
    expect(problems({ GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: 'x' })).toEqual([]);
    expect(problems({ GOOGLE_CLIENT_ID: id })).toEqual(['GOOGLE_CLIENT_SECRET']);
    expect(problems({ GOOGLE_CLIENT_SECRET: 'x' })).toEqual(['GOOGLE_CLIENT_ID']);
  });
  it('refuse something that is not a client ID', () => {
    expect(problems({ GOOGLE_CLIENT_ID: 'my-project', GOOGLE_CLIENT_SECRET: 'x' })).toContain('GOOGLE_CLIENT_ID');
  });
});
