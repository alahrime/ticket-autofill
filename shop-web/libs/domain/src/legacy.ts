// What the old (v1) InvoMax bills are matched and grouped on, kept from the retired InvoMax library unchanged.

/** A plate as a key: letters and digits only, upper-cased ("xks-4827" -> "XKS4827"). */
export function normalPlate(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** A phone as a key: its digits only. */
export function phoneDigits(s: string): string {
  return s.replace(/\D/g, '');
}

/** Codes whose job is named only in the description: one group per description, not per code. */
export const GENERIC_CODES: readonly string[] = ['LABOR', 'INSTALL-'];
