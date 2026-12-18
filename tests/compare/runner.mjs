// Translation comparison runner: loads one extension into Edge via Playwright, visits each site,
// captures timing / layout / request metrics and the raw Google request-response pairs.
//
// usage: node tests/compare/runner.mjs ilt|imt
// env: SITES=wikipedia,stackoverflow  LIMIT=4  REPEATS=3  VIEWPORT=375x812
import fs from 'node:fs';
import path from 'node:path';
import { launch, configure, extensionUrl, OUT, WRAP_SEL, VIEWPORT } from './common.mjs';
import { pickSites } from './sites.mjs';

const cfgName = process.argv[2];
if (cfgName !== 'ilt' && cfgName !== 'imt') {
  console.error('usage: node tests/compare/runner.mjs ilt|imt');
  process.exit(1);
}

const REPEATS = Math.max(1, Number(process.env.REPEATS) || 1);
const RESULTS = path.join(OUT, 'results');
const SHOTS = path.join(RESULTS, cfgName);
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await launch('runner', cfgName);
ctx.setDefaultTimeout(45000);
const extId = await configure(ctx, cfgName);
console.log(`[${cfgName}] extension id ${extId}`);

function parseGooglePairs(rec) {
  const pairs = [];
  let url;
  try {
    url = new URL(rec.url);
  } catch {
    return pairs;
  }
  if (!/translate\.googleapis\.com$/.test(url.hostname)) return pairs;
  let qs = url.searchParams.getAll('q');
  if (rec.method === 'POST' && rec.postData) {
    try {
      qs = qs.concat(new URLSearchParams(rec.postData).getAll('q'));
    } catch {}
  }
  if (!qs.length) return pairs;
  let data;
  try {
    data = JSON.parse(rec.body);
  } catch {
    return pairs;
  }
  let outs = [];
  if (Array.isArray(data)) {
    outs = data.map((d) => (Array.isArray(d) ? String(d[0] ?? '') : typeof d === 'string' ? d : ''));
  } else if (data && Array.isArray(data.sentences)) {
    outs = [data.sentences.map((s) => s.trans ?? '').join('')];
  }
  if (outs.length === 1 && qs.length > 1) {
    pairs.push({ src: qs.join('\n'), out: outs[0] });
  } else {
    qs.forEach((q, i) => {
      if (outs[i] !== undefined) pairs.push({ src: q, out: outs[i] });
    });
  }
  return pairs;
}

async function domMetrics(page, ext) {
  return page.evaluate((extName) => {
    const sel = extName === 'ilt' ? '.ilt-t' : '[class*="immersive-translate-target-wrapper"]';
    const all = Array.from(document.querySelectorAll(sel));
    const wrappers = all.filter((e) => !e.parentElement?.closest(sel));
    let clipped = 0;
    let offscreen = 0;
    let inline = 0;
    let block = 0;
    let flexDirect = 0;
    let blockInInline = 0;
    let zero = 0;
    let overlaps = 0;
    let insidePre = 0;
    let insideButton = 0;
    let addedHeight = 0;
    const vw = document.documentElement.clientWidth;
    for (const w of wrappers) {
      const r = w.getBoundingClientRect();
      const cs = getComputedStyle(w);
      if (!r.width || !r.height) {
        zero++;
        continue;
      }
      if (r.right > vw + 2 || r.left < -2) offscreen++;
      if (cs.display === 'inline') inline++;
      else {
        block++;
        addedHeight += r.height;
      }
      const pa = w.parentElement;
      if (pa) {
        const pcs = getComputedStyle(pa);
        if (/(inline-)?(flex|grid)/.test(pcs.display) && !pa.classList.contains('ilt-g')) flexDirect++;
        if (cs.display !== 'inline' && pcs.display.startsWith('inline')) blockInInline++;
        if (pa.closest('pre')) insidePre++;
        if (pa.closest('button, [role="button"], a[role="button"], summary, label')) insideButton++;
        for (const sib of pa.children) {
          if (sib === w || sib.contains(w) || w.contains(sib)) continue;
          const sr = sib.getBoundingClientRect();
          if (!sr.width || !sr.height) continue;
          const ox = Math.min(r.right, sr.right) - Math.max(r.left, sr.left);
          const oy = Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top);
          if (ox > 4 && oy > 4 && ox * oy > 0.3 * Math.min(r.width * r.height, sr.width * sr.height)) {
            overlaps++;
            break;
          }
        }
      }
      let p = w.parentElement;
      while (p && p !== document.body) {
        const pcs = getComputedStyle(p);
        if ((pcs.overflowX === 'hidden' || pcs.overflowX === 'clip') && p.scrollWidth > p.clientWidth) {
          if (r.right > p.getBoundingClientRect().right + 2) {
            clipped++;
            break;
          }
        }
        p = p.parentElement;
      }
    }
    const vis = (e) => {
      const cs = getComputedStyle(e);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && e.getClientRects().length > 0;
    };
    const codeEls = Array.from(document.querySelectorAll('pre, code')).filter(vis);
    const codeWithCjk = codeEls.filter((e) => /[\u3400-\u9fff]/.test(e.textContent || ''));
    const text = document.body.innerText || '';
    const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length;
    const samples = [];
    for (const w of wrappers) {
      const t = (w.innerText || w.textContent || '').replace(/\s+/g, ' ').trim();
      if (t) samples.push(t.slice(0, 160));
      if (samples.length >= 12) break;
    }
    return {
      wrappers: wrappers.length,
      clipped,
      offscreen,
      inline,
      block,
      flexDirect,
      blockInInline,
      zero,
      overlaps,
      insidePre,
      insideButton,
      addedHeight,
      layoutShift: window.__iltCls ?? null,
      docOverflowX: Math.max(0, document.documentElement.scrollWidth - vw),
      codeBlocks: codeEls.length,
      codeBlocksWithCjk: codeWithCjk.length,
      bodyTextChars: text.length,
      bodyCjkChars: cjk,
      scrollHeight: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
      viewportWidth: vw,
      samples,
    };
  }, ext);
}

const RECORD_CAP = 30000;
let currentRecords = null;
await ctx.route('**/translate.googleapis.com/**', async (route) => {
  const req = route.request();
  const rec = { url: req.url(), method: req.method(), postData: (req.postData() || '').slice(0, RECORD_CAP), body: '', error: '' };
  try {
    const response = await route.fetch();
    try {
      rec.body = (await response.text()).slice(0, RECORD_CAP);
    } catch {}
    await route.fulfill({ response });
  } catch (e) {
    rec.error = String(e).slice(0, 200);
    await route.continue().catch(() => {});
  }
  if (currentRecords) currentRecords.push(rec);
});

async function runSite(name, rawUrl) {
  const rec = { name, url: rawUrl, status: 'ok', error: '', requests: [], pairs: [] };
  const page = await ctx.newPage();
  const netRecords = [];
  currentRecords = netRecords;
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && consoleErrors.length < 5) consoleErrors.push(m.text().slice(0, 200));
  });
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  await page.addInitScript(() => {
    window.__iltCls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__iltCls += e.value;
      }).observe({ type: 'layout-shift', buffered: true });
    } catch {}
  });

  const t0 = Date.now();
  try {
    await page.goto(extensionUrl(cfgName, rawUrl), { waitUntil: 'domcontentloaded', timeout: 60000 });
    rec.loadMs = Date.now() - t0;
    await page.waitForTimeout(800);
    const countSel = WRAP_SEL[cfgName];
    const poll = async () => {
      try {
        return await page.locator(countSel).count();
      } catch {
        return 0;
      }
    };
    let firstMs = null;
    for (let i = 0; i < 50; i++) {
      if ((await poll()) > 0) {
        firstMs = Date.now() - t0;
        break;
      }
      await page.waitForTimeout(500);
    }
    rec.firstTranslationMs = firstMs;

    await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      let y = 0;
      for (let i = 0; i < 80; i++) {
        y += 400;
        window.scrollTo(0, y);
        await sleep(220);
        if (y >= document.documentElement.scrollHeight) break;
      }
      window.scrollTo(0, 0);
    });

    let last = -1;
    let stable = 0;
    for (let i = 0; i < 120; i++) {
      const n = await poll();
      if (n === last && n >= 0) stable++;
      else stable = 0;
      last = n;
      if (stable >= 3) break;
      await page.waitForTimeout(700);
    }
    rec.stableMs = Date.now() - t0;
    await page.waitForTimeout(1200);

    rec.metrics = await domMetrics(page, cfgName);
    rec.pending = cfgName === 'ilt' ? await page.locator('.ilt-p, .ilt-p-sk').count() : 0;
    rec.title = await page.title();
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  } catch (e) {
    rec.status = 'error';
    rec.error = String(e && e.message ? e.message : e).slice(0, 400);
  }
  rec.consoleErrors = consoleErrors;
  rec.requests = netRecords;
  rec.pairs = netRecords.flatMap(parseGooglePairs);
  rec.requestCount = netRecords.length;
  rec.sourceChars = rec.pairs.reduce((a, p) => a + p.src.length, 0);
  rec.elapsedMs = Date.now() - t0;
  await page.close().catch(() => {});
  currentRecords = null;
  await sleep(600);
  return rec;
}

const median = (xs) => {
  const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};

const results = [];
for (const [name, rawUrl] of pickSites(process.env.SITES).slice(0, process.env.LIMIT ? +process.env.LIMIT : undefined)) {
  const runs = [];
  for (let i = 0; i < REPEATS; i++) runs.push(await runSite(name, rawUrl));
  const rec = runs[Math.floor(runs.length / 2)] ?? runs[0];
  rec.repeats = runs.length;
  if (runs.length > 1) {
    rec.firstTranslationMs = median(runs.map((r) => r.firstTranslationMs));
    rec.stableMs = median(runs.map((r) => r.stableMs));
    const keys = Object.keys(rec.metrics ?? {});
    for (const k of keys) {
      if (typeof rec.metrics[k] === 'number') rec.metrics[k] = median(runs.map((r) => r.metrics?.[k])) ?? rec.metrics[k];
    }
    rec.requestCount = median(runs.map((r) => r.requestCount)) ?? rec.requestCount;
  }
  results.push(rec);
  console.log(
    `[${cfgName}] ${name}: ${rec.status} wrappers=${rec.metrics?.wrappers ?? '-'} pairs=${rec.pairs.length} reqs=${rec.requestCount} first=${rec.firstTranslationMs ?? '-'}ms stable=${rec.stableMs ?? '-'}ms${REPEATS > 1 ? ` (median of ${runs.length})` : ''} ${rec.error || ''}`,
  );
}

fs.mkdirSync(RESULTS, { recursive: true });
fs.writeFileSync(path.join(RESULTS, `${cfgName}.json`), JSON.stringify(results, null, 1));
console.log(`[${cfgName}] wrote ${path.join(RESULTS, `${cfgName}.json`)} (viewport ${VIEWPORT.width}x${VIEWPORT.height})`);
await ctx.close();
