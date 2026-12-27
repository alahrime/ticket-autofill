# Myopic's brand files

**The logo here is a placeholder**, a made-up mark, until the owner provides Myopic's own logo. Do not submit it for Google's brand verification.

| File | What | Served at |
|---|---|---|
| `logo.svg` | the logo on the sign-in screen | `/brand/logo.svg` |
| `icon-192.png`, `icon-512.png` | home-screen, desktop and tab icons (transparent around the mark) | `/brand/` |
| `icon-maskable-512.png` | the icon a phone may crop to its own shape: the mark at 75% on a full square of the background colour | `/brand/` |
| `manifest.webmanifest` | the installable app's name, colours and icons | `/manifest.webmanifest` |

To swap the logo, replace these files (same names and sizes); no code changes. Browsers keep them for up to an hour.

## How the PNGs were made

From `logo.svg`, by screenshotting it in Playwright's Chromium. Save this as `icons.js` in `shop-web/` and run `node icons.js` there (delete it afterwards; set `CHROMIUM` to a local browser's path if Playwright's own isn't installed):

```js
const { readFileSync } = require('node:fs');
const { chromium } = require('@playwright/test');
(async () => {
  const svg = readFileSync('../web/brand/logo.svg', 'utf8');
  const src = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const page = await browser.newPage();
  // [file, side, background (none: transparent), the logo's share of the side]
  for (const [file, side, bg, share] of [
    ['icon-192.png', 192, null, 1],
    ['icon-512.png', 512, null, 1],
    ['icon-maskable-512.png', 512, '#0f1419', 0.75],
  ]) {
    await page.setViewportSize({ width: side, height: side });
    await page.setContent(
      `<body style="margin:0;width:${side}px;height:${side}px;display:grid;place-items:center;background:${bg ?? 'transparent'}">` +
        `<img src="${src}" width="${side * share}" height="${side * share}"></body>`,
    );
    await page.locator('img').evaluate((i) => i.decode());
    await page.screenshot({ path: `../web/brand/${file}`, omitBackground: !bg });
  }
  await browser.close();
})();
```
