import { isReservedForSignup } from './tenant-resolver.service';

describe('names an ISP cannot sign up with', () => {
  it.each(['www', 'api', 'app', 'hub', 'hub1', 'hub2', 'hub-3', 'hub12', 'ns1', 'mx', 'smtp', 'radius', 'login', 'billing', 'netport'])('%s is reserved', (slug) =>
    expect(isReservedForSignup(slug)).toBe(true),
  );

  it.each(['fastnet', 'hubnet', 'nairobi-hub', 'hub1-fibre', 'mxnet', 'paylink', 'supportnet', 'netport-kisumu'])('%s is allowed', (slug) => expect(isReservedForSignup(slug)).toBe(false));
});
