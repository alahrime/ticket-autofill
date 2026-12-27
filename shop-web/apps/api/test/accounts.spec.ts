// What is left of accounts.ts: name folding (technicians' names on tickets) and the key a client address is counted
// under (the sign-in rate limit).
import { casefold, clientKey } from '../src/accounts';

test('names fold as casefold', () => {
  for (const n of ['Strauß', 'STRAUẞ', 'strauß']) expect(casefold(n)).toBe(casefold('Strauss'));
  expect(casefold('ﬁ')).toBe('fi');
  expect(casefold('ı')).not.toBe(casefold('i')); // casefold keeps the dotless i apart
});

test('client keys: an IPv4 address as it is, an IPv6 one by its /64', () => {
  expect(clientKey('203.0.113.9')).toBe('203.0.113.9');
  expect(clientKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
  expect(clientKey('2001:db8:1:2:ffff::9')).toBe('2001:db8:1:2::/64');
  expect(clientKey('2001:db8:1:3::1')).not.toBe(clientKey('2001:db8:1:2::1'));
  expect(clientKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
  expect(clientKey('not an ip')).toBe('not an ip');
  expect(clientKey('')).toBe('');
});
