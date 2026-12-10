// The keys old bills are matched on, and the codes whose job is named only in the description (moved from the
// retired InvoMax library with their cases).
import { GENERIC_CODES, normalPlate, phoneDigits } from './index.js';

test('keys', () => {
  expect(normalPlate(' xks-4827 ')).toBe('XKS4827');
  expect(phoneDigits('(555)010-0000')).toBe('5550100000');
});

test('normalPlate keeps letters and digits only, upper-cased', () => {
  expect(normalPlate('tst 0001')).toBe('TST0001');
  expect(normalPlate('·-·')).toBe('');
  expect(normalPlate('')).toBe('');
});

test('phoneDigits keeps digits only', () => {
  expect(phoneDigits('555.010.0000 x12')).toBe('555010000012');
  expect(phoneDigits('')).toBe('');
});

test('GENERIC_CODES: LABOR and INSTALL-, one group per description', () => {
  expect(GENERIC_CODES).toEqual(['LABOR', 'INSTALL-']);
});
