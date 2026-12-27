// Server-rendered pages (pinweb.page, shop.py's web_page): the sign-in screen (with a line when a sign-in was refused),
// "Choose a shop" and the placeholders. No data on them but a person's own shops' names, and every value put in is escaped. No script.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Response } from 'express';

export const HTML = 'text/html; charset=utf-8';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' };

/** Python's html.escape(s, quote=True). */
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c] as string);

/** A whole page: title escaped, body is HTML. */
export function page(title: string, body: string): string {
  const t = escapeHtml(title);
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t}</title>
<style>:root{color-scheme:dark}body{font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:40px 16px;background:#0f1419;color:#e6edf3;text-align:center}
button,a.big{font:inherit;font-size:22px;padding:12px;border-radius:10px;width:100%;max-width:280px;box-sizing:border-box}
button,a.big{border:0;background:#4c8dff;color:#0b1220;font-weight:600}
:focus-visible{outline:3px solid #4c8dff;outline-offset:2px}
a.big{display:inline-block;margin:10px 0;text-decoration:none} p.err{color:#ffb4ae}
svg.logo{width:96px;height:96px;margin:8px 0 16px} form{margin:10px 0}</style></head><body>
<h1>${t}</h1>
${body}
</body></html>`;
}

const PRODUCT = 'Myopic';
/** A placeholder mark until Myopic's own logo comes (phase 4's Task 5 brings the real files). */
const LOGO =
  '<svg class="logo" viewBox="0 0 64 64" role="img" aria-label="Myopic logo"><circle cx="32" cy="32" r="30" fill="#4c8dff"/>' +
  '<path d="M10 32c6-10 14-15 22-15s16 5 22 15c-6 10-14 15-22 15s-16-5-22-15z" fill="#0f1419"/>' +
  '<circle cx="32" cy="32" r="8" fill="#e6edf3"/></svg>';

/** The sign-in screen's lines. */
export const NOT_SET_UP = "Sign-in isn't set up yet.";
export const REFUSED = "Sign-in didn't work. Try again.";
export const NO_ACCESS = "You don't have access. Ask your shop admin to invite you.";
export const TOO_MANY = 'Too many sign-in attempts. Wait a few minutes and try again.';

/** The sign-in screen: the logo and "Continue with Google" (only once Google's values are set), with a line under it. */
export function signInPage(ready: boolean, msg = ''): string {
  const go = ready ? '<a class="big" href="/auth/google/start">Continue with Google</a>' : '';
  const line = ready ? msg : NOT_SET_UP;
  return page(PRODUCT, `${LOGO}<br>${go}<p class="err">${escapeHtml(line)}</p>`);
}

/** After a Google sign-in for someone in several shops: one button per shop (names escaped). */
export function choosePage(shops: ReadonlyArray<{ id: number; name: string }>): string {
  const buttons = shops
    .map(
      (s) =>
        `<form method="post" action="/signin/choose"><input type="hidden" name="shop" value="${s.id}">` +
        `<button class="big">${escapeHtml(s.name)}</button></form>`,
    )
    .join('\n');
  return page(PRODUCT, `${LOGO}<h2>Choose a shop</h2>\n${buttons}`);
}

/** web/<name>.html read fresh each time (edit and reload); a placeholder until it's built. name is ours, never the URL's. */
export async function webPage(webDir: string, name: 'admin' | 'tech'): Promise<Buffer | string> {
  try {
    return await readFile(join(webDir, `${name}.html`));
  } catch {
    return page('Not built yet', `<p>The ${name} page isn't built yet.</p><p><a href="/">Back</a></p>`);
  }
}

export function sendHtml(res: Response, status: number, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.status(status).set(headers).set('Content-Type', HTML).send(body);
}

/** An empty redirect (as shop.py: text/plain, no body), with any extra headers. */
export function redirect(res: Response, status: 302 | 303, to: string, headers: Record<string, string> = {}): void {
  res.status(status).set(headers).set({ Location: to, 'Content-Type': 'text/plain' }).send('');
}
