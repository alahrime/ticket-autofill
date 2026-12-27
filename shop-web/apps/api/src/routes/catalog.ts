// Part hints from the shop's parts catalog, the catalog as a CSV file (the admin's download and upload) and the
// year / make / model lists (shop.py: hints, vehicles and their routes).
import { readFileSync } from 'node:fs';
import type { RequestHandler } from 'express';
import { Router } from 'express';
import { pyStrip } from '@shop/domain';
import { type Hint, type Part, parseParts, toCsv } from '../catalog/csv';
import { BadInput, TooBig } from '../errors';
import { validRequest } from '../http/contract';
import { depsOf } from '../http/deps';
import { MAX_BODY, readBody } from '../http/security';
import { shopRoute } from '../http/shop-route';
import { queryValues, sensitive, SENSITIVE, signedIn } from '../view';

export type { Hint, Part } from '../catalog/csv';

export const MAX_HINTS = 8;

/** Up to MAX_HINTS of `parts` whose code, description or aliases contain q (any case); [] for an empty q. */
export function hints(q: string, parts: Part[]): Hint[] {
  const want = pyStrip(q).toLowerCase();
  if (!want) return [];
  return parts
    .filter(
      (p) =>
        p.code.toLowerCase().includes(want) ||
        p.description.toLowerCase().includes(want) ||
        p.aliases.some((a) => a.includes(want)),
    )
    .slice(0, MAX_HINTS)
    .map(({ code, description, part_price, labor_price }) => ({
      code,
      description,
      part_price,
      labor_price,
    }));
}

const vehicleCache = new Map<string, Buffer>();

/** vehicles.json as bytes, read once per path; {} when missing or not JSON. */
export function vehicles(path: string): Buffer {
  let raw = vehicleCache.get(path);
  if (!raw) {
    try {
      raw = readFileSync(path);
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      raw = Buffer.from('{}');
    }
    vehicleCache.set(path, raw);
  }
  return raw;
}

/** The largest catalog file an upload may send. */
export const MAX_CSV = MAX_BODY;

/** req.body = the CSV text sent: 400 for another Content-Type or text that isn't UTF-8, 413 over MAX_CSV. */
const csvBody: RequestHandler = async (req, _res, next) => {
  const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'text/csv') throw new BadInput('send CSV (Content-Type: text/csv)');
  const raw = await readBody(req, MAX_CSV, () => new TooBig());
  try {
    req.body = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    throw new BadInput('the file must be UTF-8 text');
  }
  next();
};

export function catalogRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });
  r.get('/api/vehicles', signedIn(), (req, res) => {
    res.setHeader('Content-Type', 'application/json'); // as Python: the file's bytes, no charset added
    res.send(vehicles(depsOf(req).config.vehicles));
  });
  r.get('/api/catalog', signedIn('admin', 'mechanic'), validRequest, shopRoute('any', async ({ q }, req, res) => {
    const want = queryValues(req.originalUrl, 'q')[0] ?? '';
    res.json(pyStrip(want) ? hints(want, await depsOf(req).catalog.all(q)) : []);
  }));
  r.get('/api/catalog/csv', signedIn('admin'), validRequest, shopRoute('admin', async ({ q }, req, res) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="parts.csv"');
    res.send(toCsv(await depsOf(req).catalog.all(q)));
  }));
  // the file is read and checked before the shop's transaction starts; the replace is all or nothing
  r.put('/api/catalog/csv', sensitive(), csvBody, validRequest, async (req, res, next) => {
    res.locals['parts'] = parseParts(req.body as string);
    next();
  }, shopRoute('admin', async ({ q, audit }, req, res) => {
    const count = await depsOf(req).catalog.replace(q, res.locals['parts'] as Part[]);
    await audit('catalog.upload', 'catalog', { count });
    res.json({ count });
  }, SENSITIVE));
  return r;
}
