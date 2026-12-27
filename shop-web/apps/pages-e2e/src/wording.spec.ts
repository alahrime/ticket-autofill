// No page names the old billing program: every string a person can read (the text and labels of web/admin.html,
// web/tech.html and the public web/home.html and web/privacy.html, the strings of their scripts, the strings and JSX text of apps/admin-app/src, and the server's
// own sign-in pages, apps/api/src/http/pages.ts) is free of
// "InvoMax". Identifiers, settings keys, API paths, imports and comments may keep the name: they are skipped, so
// is a string that is a bare key ('invomax', as in `source === 'invomax'`).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import * as ts from 'typescript';
import { REPO } from './global-setup';

const OLD = /invomax/i;
/** A key, not words: `source === 'invomax'`, `"invomax" in b`, a settings key, a path. */
const isKey = (s: string): boolean => /^[\w./@#:=[\]"'-]*$/.test(s) && !/\s/.test(s) && !/^[A-Z]/.test(s);

/** The readable strings of a script: its string literals (not import paths or bare keys) and its JSX text. */
function scriptStrings(code: string, name: string): string[] {
  const kind = name.endsWith('.tsx') ? ts.ScriptKind.TSX : name.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, kind);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      if (!isKey(n.text)) out.push(n.text);
    } else if (ts.isJsxText(n)) {
      out.push(n.text);
    }
    n.forEachChild(visit);
  };
  visit(file);
  return out;
}

/** The readable parts of a page: its text, the attributes people see or hear, and its scripts' strings. */
function pageStrings(html: string, name: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) out.push(...scriptStrings(m[1] ?? '', `${name}.js`));
  const rest = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  for (const m of rest.matchAll(/\s(?:aria-label|title|placeholder|alt|value|content)="([^"]*)"/gi)) if (!isKey(m[1] ?? '')) out.push(m[1] ?? '');
  out.push(...rest.replace(/<[^>]*>/g, ' ').split('\n'));
  return out;
}

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f) && f !== 'test-utils.tsx' && f !== 'test-setup.ts' ? [p] : [];
  });

const PAGES = ['admin.html', 'tech.html', 'home.html', 'privacy.html'];

/** "file: the string" for every readable string matching `word` (src/print/ left out when `skipPrint`). */
function offenders(word: RegExp = OLD, skipPrint = false): string[] {
  const found: string[] = [];
  for (const page of PAGES) {
    const p = join(REPO, 'web', page);
    for (const s of pageStrings(readFileSync(p, 'utf8'), page)) if (word.test(s)) found.push(`${page}: ${s.trim().slice(0, 120)}`);
  }
  // the server's own pages (sign-in, choose a shop): their HTML is in pages.ts's strings
  const served = join(REPO, 'shop-web', 'apps', 'api', 'src', 'http', 'pages.ts');
  for (const s of scriptStrings(readFileSync(served, 'utf8'), served)) if (word.test(s)) found.push(`api/src/http/pages.ts: ${s.trim().slice(0, 120)}`);
  const src = join(REPO, 'shop-web', 'apps', 'admin-app', 'src');
  for (const p of sources(src)) {
    if (skipPrint && relative(src, p).split(/[\\/]/)[0] === 'print') continue;
    for (const s of scriptStrings(readFileSync(p, 'utf8'), p)) if (word.test(s)) found.push(`${relative(src, p)}: ${s.trim()}`);
  }
  return found;
}

test('no page names the old billing program in anything a person reads', () => {
  expect(offenders()).toEqual([]);
});

test('the scan sees what it should: a string, a label and JSX text are caught; keys and comments are not', () => {
  const html = '<p>Send to InvoMax</p><b aria-label="InvoMax"></b><!-- InvoMax --><script>// InvoMax\nif (s === "invomax") x("To InvoMax");</script>';
  expect(pageStrings(html, 't').filter((s) => OLD.test(s)).map((s) => s.trim())).toEqual(['To InvoMax', 'InvoMax', 'Send to InvoMax']);
  const tsx = "import x from '../legacy/invomax';\n// InvoMax\nconst a = k === 'invomax' ? `InvoMax bill #${n}` : '';\nconst b = <p>No InvoMax bill</p>;";
  expect(scriptStrings(tsx, 't.tsx').filter((s) => OLD.test(s)).map((s) => s.trim())).toEqual(['InvoMax bill #', 'No InvoMax bill']);
});

test('the public pages are scanned, and run no script', () => {
  for (const page of ['home.html', 'privacy.html']) {
    expect(PAGES).toContain(page);
    expect(readFileSync(join(REPO, 'web', page), 'utf8')).not.toMatch(/<script/i);
  }
});

// The people who do the work are technicians on every page: no "Mechanic" anyone reads (the `mechanic` field, the
// 'mechanic' role, /api/mechanics and comments keep the old word; the printed bill is changed on its own).
const MECH = /mechanic/i;

test('no page calls the technicians mechanics in anything a person reads', () => {
  expect(offenders(MECH, true)).toEqual([]);
});

test('the technician scan catches readable text, and skips keys, selectors and paths', () => {
  const html =
    '<title>Mechanic</title>\n<h2>Mechanics &amp; admins</h2>\n<option value="mechanic">Mechanic</option>\n' +
    '<script>// mechanic\nq("#t-mechanic"); q(\'.ferr[data-for="mechanic"]\'); api("/api/mechanics"); say("Pick the mechanic first.");</script>';
  expect(pageStrings(html, 't').filter((s) => MECH.test(s)).map((s) => s.trim()).filter(Boolean)).toEqual([
    'Pick the mechanic first.',
    'Mechanic',
    'Mechanics &amp; admins',
    'Mechanic',
  ]); // the option's value="mechanic" is a key, not words
});

// v2 runs on a server, not on the shop's PC, and an approved ticket is billed here: no "shop PC" and no "Sent to
// billing" anyone reads (comments and the old tickets' stored status keep the history).
test('no page says "shop PC" or "Sent to billing" in anything a person reads', () => {
  expect(offenders(/shop PC/i)).toEqual([]);
  expect(offenders(/sent to billing/i)).toEqual([]);
});
