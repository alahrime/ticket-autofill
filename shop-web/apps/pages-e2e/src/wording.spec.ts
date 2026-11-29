// No page names the old billing program: every string a person can read (the text and labels of web/admin.html
// and web/tech.html, the strings of their scripts, and the strings and JSX text of apps/admin-app/src) is free of
// "InvoMax". Identifiers, settings keys, API paths, imports and comments may keep the name: they are skipped, so
// is a string that is a bare key ('invomax', as in `source === 'invomax'`).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import * as ts from 'typescript';
import { REPO } from './global-setup';

const OLD = /invomax/i;
/** A key, not words: `source === 'invomax'`, `"invomax" in b`, a settings key, a path. */
const isKey = (s: string): boolean => /^[\w./@-]*$/.test(s) && !/\s/.test(s) && !/^[A-Z]/.test(s);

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
  for (const m of rest.matchAll(/\s(?:aria-label|title|placeholder|alt|value|content)="([^"]*)"/gi)) out.push(m[1] ?? '');
  out.push(...rest.replace(/<[^>]*>/g, ' ').split('\n'));
  return out;
}

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f) && f !== 'test-utils.tsx' && f !== 'test-setup.ts' ? [p] : [];
  });

/** "file: the string" for every readable string naming the old program. */
function offenders(): string[] {
  const found: string[] = [];
  for (const page of ['admin.html', 'tech.html']) {
    const p = join(REPO, 'web', page);
    for (const s of pageStrings(readFileSync(p, 'utf8'), page)) if (OLD.test(s)) found.push(`${page}: ${s.trim().slice(0, 120)}`);
  }
  const src = join(REPO, 'shop-web', 'apps', 'admin-app', 'src');
  for (const p of sources(src)) {
    for (const s of scriptStrings(readFileSync(p, 'utf8'), p)) if (OLD.test(s)) found.push(`${relative(src, p)}: ${s.trim()}`);
  }
  return found;
}

test('no page names the old billing program in anything a person reads', () => {
  expect(offenders()).toEqual([]);
});

test('the scan sees what it should: a string, a label and JSX text are caught; keys and comments are not', () => {
  const html = '<p>Send to InvoMax</p><b aria-label="InvoMax"></b><!-- InvoMax --><script>// InvoMax\nif (s === "invomax") x("To InvoMax");</script>';
  expect(pageStrings(html, 't').filter((s) => OLD.test(s)).map((s) => s.trim())).toEqual(['To InvoMax', 'InvoMax', 'Send to InvoMax']);
  const tsx = "import x from '@shop/invomax';\n// InvoMax\nconst a = k === 'invomax' ? `InvoMax bill #${n}` : '';\nconst b = <p>No InvoMax bill</p>;";
  expect(scriptStrings(tsx, 't.tsx').filter((s) => OLD.test(s)).map((s) => s.trim())).toEqual(['InvoMax bill #', 'No InvoMax bill']);
});
