// A logo's types and how each file starts, shared by the upload route and `shop-setup`, so a logo is the image its
// type says (a sanity check: `/shop-logo` sends nosniff and the no-script CSP whatever the bytes are).

/** The types a logo may be, and whether bytes look like each. */
export const LOGO_TYPES: Readonly<Record<string, (b: Buffer) => boolean>> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/svg+xml': (b) => /<svg[\s>/]/i.test(b.toString('utf8')),
};

/** True if `bytes` look like a logo of `type` (false for a type that isn't a logo's). */
export const looksLike = (type: string, bytes: Buffer): boolean => LOGO_TYPES[type]?.(bytes) ?? false;
