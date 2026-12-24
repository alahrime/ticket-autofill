// Job mapping (admin): InvoMax's line groups with their proposals and rules, how much is mapped, and adding or
// dropping a rule. Money out is dollars.
import { Router } from 'express';
import type { User } from '../accounts';
import { BadInput } from '../errors';
import { validRequest } from '../http/contract';
import { depsOf } from '../http/deps';
import { jsonBody } from '../http/security';
import { shopRoute } from '../http/shop-route';
import { checkWords, IGNORE } from '../jobs/jobmap';
import { queryValues, signedIn } from '../view';
import { loadParts } from './catalog';

export const GROUPS_PER_PAGE = 100;
export const MAX_CODE = 8;
export const MAX_WORDS = 10;
const WORD = /^[A-Z0-9]{1,40}$/; // checkWords then wants a letter in each

type Body = Record<string, unknown>;

const byOf = (user: User): string => `admin#${user.id}`;

function imCode(v: unknown): string {
  if (typeof v === 'string' && v.length >= 1 && v.length <= MAX_CODE) return v;
  throw new BadInput(`im_code must be 1 to ${MAX_CODE} characters`);
}

/** Up to MAX_WORDS words that checkWords keeps as sent (so delete finds exactly what put stored). */
function words(code: string, v: unknown): string[] {
  if (Array.isArray(v) && v.length <= MAX_WORDS && v.every((w) => typeof w === 'string' && WORD.test(w)))
    return checkWords(code, v as string[]);
  throw new BadInput(`words must be up to ${MAX_WORDS} upper-case letters-and-digits words`);
}

export function jobMapRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });
  const admin = signedIn('admin');

  r.get('/api/job-map', admin, validRequest, shopRoute('admin', async ({ q, shopId }, req, res) => {
    const url = req.originalUrl;
    const page = queryValues(url, 'page')[0] ?? '1';
    if (!/^[1-9]\d{0,5}$/.test(page)) throw new BadInput('page must be 1 or more');
    const unmapped = queryValues(url, 'unmapped')[0] ?? '0';
    if (unmapped !== '0' && unmapped !== '1') throw new BadInput('unmapped must be 0 or 1');
    const n = Number(page);
    const jobs = depsOf(req).jobs;
    const groups = (await jobs.groups(q, shopId, { unmappedOnly: unmapped === '1' })).slice((n - 1) * GROUPS_PER_PAGE, n * GROUPS_PER_PAGE);
    res.json({ groups, coverage: await jobs.coverage(q, shopId), page: n });
  }));

  r.get('/api/job-map/rules', admin, validRequest, shopRoute('admin', async ({ q }, req, res) => {
    const rules = (await depsOf(req).jobs.map.rules(q))
      .map(({ im_code, words, job, made_by, made_at }) => ({ im_code, words, job, made_by, made_at }))
      .sort((a, b) => (a.im_code < b.im_code ? -1 : a.im_code > b.im_code ? 1 : a.words.join(' ').localeCompare(b.words.join(' '), 'en')));
    res.json({ rules });
  }));

  r.post('/api/job-map', admin, jsonBody, validRequest, shopRoute('admin', async ({ q, user }, req, res) => {
    const d = req.body as Body;
    const code = imCode(d['im_code']);
    const w = words(code, d['words']);
    const job = d['job'];
    let codes: string[];
    try {
      codes = loadParts(depsOf(req).config.catalog).map((p) => p.code);
    } catch {
      codes = []; // parts.csv missing or malformed: only ignore
    }
    if (typeof job !== 'string' || (job !== IGNORE && !codes.includes(job)))
      throw new BadInput('job must be a parts.csv code or ignore');
    res.json({ rule: await depsOf(req).jobs.map.put(q, { im_code: code, words: w, job }, byOf(user)) });
  }));

  r.post('/api/job-map/delete', admin, jsonBody, validRequest, shopRoute('admin', async ({ q }, req, res) => {
    const d = req.body as Body;
    const code = imCode(d['im_code']);
    res.json({ deleted: await depsOf(req).jobs.map.remove(q, code, words(code, d['words'])) });
  }));
  return r;
}
