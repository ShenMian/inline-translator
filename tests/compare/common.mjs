// Shared helpers for the layout comparison scripts (Edge + Playwright).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
export const EXT = {
  ilt: process.env.ILT_EXT || path.join(REPO, '.output', 'chrome-mv3'),
  imt: process.env.IMT_EXT || path.join(REPO, '.research', 'immersive', 'unpacked'),
};
export const OUT = process.env.COMPARE_OUT || path.join(os.tmpdir(), 'it-compare');
export const TARGET_LANG = process.env.TARGET_LANG || 'zh-CN';
export const VIEWPORT = (() => {
  const [w, h] = (process.env.VIEWPORT || '1280x900').split('x').map(Number);
  return { width: w || 1280, height: h || 900 };
})();
export const WRAP_SEL = {
  ilt: '.ilt-t',
  imt: '[class*="immersive-translate-target-wrapper"]',
};
const BASE_ARGS = ['--no-first-run', '--no-default-browser-check', '--lang=en-US'];

export function profilePath(name) {
  const dir = path.join(OUT, `profile-${name}`);
  fs.rmSync(dir, { recursive: true, force: true });
  return dir;
}

export async function launch(name, ext, viewport = VIEWPORT) {
  const extDir = ext ? EXT[ext] : null;
  const args = extDir
    ? [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, ...BASE_ARGS]
    : BASE_ARGS;
  return chromium.launchPersistentContext(profilePath(ext ? `${name}-${ext}` : `${name}-base`), {
    executablePath: EDGE,
    headless: true,
    viewport,
    args,
  });
}

/** Configure a fresh extension profile (ILT: Google + zh-CN + auto; IMT: Google + zh-CN). */
export async function configure(ctx, ext) {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 30000 }));
  const id = sw.url().split('/')[2];
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${id}/popup.html`);
  await page.waitForTimeout(1500);
  if (ext === 'ilt') {
    await page.evaluate(async (lang) => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set({
        settings: { targetLang: lang, service: 'google', auto: true, floating: false, pending: 'skeleton' },
      });
    }, TARGET_LANG);
  } else {
    await page.getByText('English', { exact: true }).first().click();
    await page.getByRole('listbox').getByText('Simplified Chinese (简体中文)', { exact: true }).click();
    await page.waitForTimeout(1500);
    if (!(await page.evaluate(() => document.body.innerText)).includes('Google Translate')) {
      let opened = false;
      for (let i = 0; i < 20 && !opened; i++) {
        for (const label of ['Microsoft Translator', 'Free Translation Service']) {
          const loc = page.getByText(label, { exact: true }).first();
          if (await loc.count()) {
            await loc.click();
            opened = true;
            break;
          }
        }
        if (!opened) await page.waitForTimeout(500);
      }
      if (!opened) throw new Error('IMT service menu trigger not found');
      await page.locator('.custom-select-item', { hasText: 'Google Translate' }).first().click();
      await page.waitForTimeout(800);
    }
  }
  await page.close();
  return id;
}

/** Wait until the wrapper count is stable for `stable` consecutive polls. */
export async function waitStable(page, ext, { min = 1, stable = 3, polls = 120, interval = 500 } = {}) {
  let last = -1;
  let same = 0;
  for (let i = 0; i < polls; i++) {
    let n = 0;
    try {
      n = await page.locator(WRAP_SEL[ext]).count();
    } catch {}
    if (n > 0 && n === last) same++;
    else same = 0;
    last = n;
    if (same >= stable && n >= min) break;
    await page.waitForTimeout(interval);
  }
  return last;
}

/** Scroll through the document so viewport-lazy translation sees below-the-fold fixtures. */
export async function scrollThrough(page) {
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let y = 0; y < document.documentElement.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await sleep(120);
    }
    window.scrollTo(0, 0);
  });
}

export function extensionUrl(ext, raw) {
  if (ext !== 'imt') return raw;
  const u = new URL(raw);
  u.searchParams.set('_immersive_translate_auto_translate', '1');
  return u.toString();
}

/** Serve REPO/tests over HTTP. URL paths: /fixtures/index.html, /compare/torture.html. */
export async function serveTests(port) {
  const root = path.join(REPO, 'tests');
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
    const file = path.resolve(root, rel || 'fixtures/index.html');
    if (!file.startsWith(root)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const type = file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : 'text/plain';
      res.writeHead(200, { 'Content-Type': type });
      res.end(data);
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return server;
}
