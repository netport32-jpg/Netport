import { planReconcile, type DesiredAccount } from './reconcile-plan';

const d = (username: string, entitled: boolean, profile: string | null = 'home10'): DesiredAccount => ({
  serviceAccountId: `sa-${username}`, customerId: `c-${username}`, type: 'pppoe', username, entitled, profile,
});

describe('planReconcile', () => {
  it('restores paid users left disabled, suspends lapsed users left enabled, fixes speed', () => {
    const plan = planReconcile(
      [d('paid', true), d('lapsed', false), d('ok', true), d('slow', true), d('gone', true)],
      [
        { type: 'pppoe', username: 'paid', disabled: true, profile: 'home10' },
        { type: 'pppoe', username: 'lapsed', disabled: false, profile: 'home10' },
        { type: 'pppoe', username: 'ok', disabled: false, profile: 'home10' },
        { type: 'pppoe', username: 'slow', disabled: false, profile: 'home5' },
        { type: 'pppoe', username: 'stranger', disabled: false, profile: 'x' },
      ],
    );
    expect(plan.actions.map((a) => `${a.kind}:${a.account.username}`)).toEqual(['restore:paid', 'suspend:lapsed', 'set_profile:slow']);
    expect(plan.missing.map((m) => m.username)).toEqual(['gone']);
    expect(plan.unknown.map((u) => u.username)).toEqual(['stranger']);
  });

  it('leaves profiles alone when the package has none, and never re-speeds a suspended user', () => {
    const plan = planReconcile([d('a', true, null), d('b', false)], [
      { type: 'pppoe', username: 'a', disabled: false, profile: 'whatever' },
      { type: 'pppoe', username: 'b', disabled: true, profile: 'other' },
    ]);
    expect(plan.actions).toEqual([]);
  });

  it('matches by service type too', () => {
    const plan = planReconcile([d('x', true)], [{ type: 'hotspot', username: 'x', disabled: false, profile: 'home10' }]);
    expect(plan.missing).toHaveLength(1);
    expect(plan.unknown).toHaveLength(1);
  });
});
