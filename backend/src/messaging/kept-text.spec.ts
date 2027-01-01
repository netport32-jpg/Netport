import { hasPrivateLink, keepsText } from './kept-text';

const lifecycle = (message: string, relatedType: string | null = 'customer') => ({ messageClass: 'lifecycle' as const, relatedType, message });

describe('which message texts may be kept', () => {
  it('keeps ordinary notices, broadcasts and outage messages', () => {
    expect(keepsText(lifecycle('Hi Jane, your Home 10 plan ends tomorrow. Pay KES 1,500 to 600000, account ACM-001.'))).toBe(true);
    expect(keepsText(lifecycle('Share your home location: https://acme.netport.co.ke/app/account'))).toBe(true);
    expect(keepsText({ messageClass: 'marketing', relatedType: 'broadcast', message: 'Offer! Reply STOP to opt out' })).toBe(true);
    expect(keepsText(lifecycle('See https://acme.test/app/tickets/3f2b8c1e-9a4d-4c6b-8f10-2a7d5e9b1c34'))).toBe(true);
  });

  it('never keeps codes, password links or anything a kind was not allowed for', () => {
    expect(keepsText({ messageClass: 'otp', relatedType: 'customer', message: 'Your code is 123456' })).toBe(false);
    expect(keepsText({ messageClass: 'password_reset', relatedType: 'customer', message: 'Set a new password' })).toBe(false);
    for (const kind of ['service_account', 'access_voucher', 'reseller', 'connection_request', 'something_new', null]) expect(keepsText(lifecycle('Hello', kind))).toBe(false);
  });

  it('spots private links and passwords inside an allowed kind', () => {
    expect(hasPrivateLink('Open https://acme.test/set-password?token=abc')).toBe(true);
    expect(hasPrivateLink('Track it: https://acme.test/connect/9fK2mQ81xTzPa0Lr7Vw.')).toBe(true);
    expect(hasPrivateLink('Pay at https://acme.test/app/payments')).toBe(false);
    expect(keepsText(lifecycle('Welcome. Username jane, password: Xy12'))).toBe(false);
  });
});
