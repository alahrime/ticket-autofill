// Job mapping rules: which parts.csv job (or 'ignore') an InvoMax bill line is, by its code and the words of its
// description. Accepted rules live in the shop's job_map rows (Postgres; every call takes the request's in-shop q).
import { GENERIC_CODES, nowIso } from '@shop/domain';
import { BadInput } from '../errors';
import type { Q } from '../pg/db';

export const IGNORE = 'ignore';
/** Matching costs line pairs x rules, on the event loop: a new rule past either cap is refused. */
export const MAX_RULES = 2000;
export const MAX_RULES_PER_CODE = 300;
const RULE_WORD = /^[A-Z0-9]*[A-Z][A-Z0-9]*$/;

export type Rule = { id: number; im_code: string; words: string[]; job: string; made_by: string; made_at: string };

/** Upper-cased, non-alphanumerics as spaces, split; tokens that are only digits dropped. */
export function normalDesc(s: string): string[] {
  return s
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t !== '' && !/^\d+$/.test(t));
}

/** A rule's words as stored and compared: normalised, each once, sorted. */
export const ruleWords = (words: string[]): string[] => [...new Set(normalDesc(words.join(' ')))].sort();

/**
 * A rule's words as sent: each upper-case letters and digits with at least one letter, so normalising keeps
 * every one (a digit-only word would vanish and leave a catch-all rule); a generic code's rule needs one. Else
 * BadInput.
 */
export function checkWords(imCode: string, words: string[]): string[] {
  const sent = new Set(words);
  const kept = ruleWords(words);
  if (!words.every((w) => RULE_WORD.test(w)) || kept.length !== sent.size || !kept.every((w) => sent.has(w)))
    throw new BadInput('each word must be upper-case letters and digits, with a letter');
  if (GENERIC_CODES.includes(imCode) && !kept.length) throw new BadInput('a LABOR or INSTALL- rule needs words');
  return kept;
}

/** A rule with its word set worked out once. */
export type Prepared = { rule: Rule; words: Set<string> };

/** Rules by code, each with its word set (for matching many lines). */
export function prepareRules(rules: Rule[]): Map<string, Prepared[]> {
  const byCode = new Map<string, Prepared[]>();
  for (const rule of rules) {
    let list = byCode.get(rule.im_code);
    if (!list) {
      list = [];
      byCode.set(rule.im_code, list);
    }
    list.push({ rule, words: new Set(rule.words) });
  }
  return byCode;
}

/** matchRule over prepared rules of the line's code: `have` is the line's word set. */
export function matchPrepared(have: Set<string>, rules: Prepared[]): Rule | null {
  let best: Rule | null = null;
  let bestSize = -1;
  for (const { rule: r, words: w } of rules) {
    if (w.size < bestSize) continue;
    let all = true;
    for (const x of w)
      if (!have.has(x)) {
        all = false;
        break;
      }
    if (!all) continue;
    const newer = best !== null && (r.made_at > best.made_at || (r.made_at === best.made_at && r.id > best.id));
    if (w.size > bestSize || newer) {
      best = r;
      bestSize = w.size;
    }
  }
  return best;
}

/**
 * The rule for a line: same code, every rule word among the line's (as a set); the most words wins, a tie
 * the newer made_at (then the higher id). An empty-words rule matches any line with that code.
 */
export function matchRule(line: { code: string; words: string[] }, rules: Rule[]): Rule | null {
  return matchPrepared(new Set(line.words), prepareRules(rules).get(line.code) ?? []);
}

type Row = Omit<Rule, 'words'> & { words: string };
const toRule = (r: Row): Rule => ({ ...r, words: r.words ? r.words.split(' ') : [] });

const COLUMNS = 'id, im_code, words, job, made_by, made_at';
const SHOP = "current_setting('app.shop_id')::int";
/** The advisory lock class of a shop's rule writes (the second key is the shop id). */
const RULE_WRITES = 0x6a6d6170; // 'jmap'

/**
 * A shop's job_map. Writes to one shop's rules take turns (as tickets.db's BEGIN IMMEDIATE made them): the caps hold,
 * and a new rule's id is the shop's highest plus one, as SQLite numbered them; other shops never wait.
 */
export class JobMap {
  async rules(q: Q): Promise<Rule[]> {
    return (await q.rows<Row>(`SELECT ${COLUMNS} FROM job_map ORDER BY id`)).map(toRule);
  }

  /**
   * A digest of every rule of the shop as this transaction sees them, for the index's version key: any committed
   * write (in any server process, in any second) changes it, and an uncommitted one doesn't. At most MAX_RULES rows.
   */
  async version(q: Q): Promise<string> {
    const r = (await q.one<{ v: string }>(
      `SELECT md5(coalesce(json_agg(json_build_array(id, im_code, words, job, made_by, made_at) ORDER BY id)::text, '')) AS v
       FROM job_map`,
    )) as { v: string };
    return r.v;
  }

  /**
   * Adds the rule, or replaces the one with the same code and words (always allowed). A new rule past
   * MAX_RULES, or MAX_RULES_PER_CODE for its code, is BadInput('too many rules').
   */
  async put(q: Q, r: { im_code: string; words: string[]; job: string }, by: string, now: Date = new Date()): Promise<Rule> {
    const words = ruleWords(r.words).join(' ');
    await q.one(`SELECT pg_advisory_xact_lock(${RULE_WRITES}, ${SHOP})`);
    const args = [r.im_code, words, r.job, by, nowIso(now)];
    let row = await q.one<Row>(
      `UPDATE job_map SET job = $3, made_by = $4, made_at = $5 WHERE im_code = $1 AND words = $2 RETURNING ${COLUMNS}`,
      args,
    );
    if (!row) {
      const n = (await q.one<{ n: number; code: number }>(
        'SELECT count(*)::int AS n, count(*) FILTER (WHERE im_code = $1)::int AS code FROM job_map',
        [r.im_code],
      )) as { n: number; code: number };
      if (n.n >= MAX_RULES || n.code >= MAX_RULES_PER_CODE) throw new BadInput('too many rules');
      row = (await q.one<Row>(
        `INSERT INTO job_map (shop_id, id, im_code, words, job, made_by, made_at)
         SELECT ${SHOP}, coalesce(max(id), 0) + 1, $1, $2, $3, $4, $5 FROM job_map RETURNING ${COLUMNS}`,
        args,
      )) as Row;
    }
    return toRule(row);
  }

  /** Drops the rule with this code and words; false when there was none. */
  async remove(q: Q, imCode: string, words: string[]): Promise<boolean> {
    return (await q.run('DELETE FROM job_map WHERE im_code = $1 AND words = $2', [imCode, ruleWords(words).join(' ')])) > 0;
  }
}
