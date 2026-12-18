// Controlled layout comparison on tests/fixtures/index.html:
// baseline (plain Edge) vs Inline Translator vs Immersive Translate.
import fs from 'node:fs';
import path from 'node:path';
import { launch, configure, extensionUrl, OUT, serveTests, scrollThrough, waitStable } from './common.mjs';

const PORT = 8899;
const URL = `http://127.0.0.1:${PORT}/fixtures/index.html`;
const server = await serveTests(PORT);

const IDS = [
  'title', 'long-title', 'p1', 'p2', 'p3', 'blockdiv', 'p4', 'pre1', 'editable', 'hiddenp',
  'flexbox', 'flexdirect', 'flex-between', 'grid-bare', 'td1', 'td2', 'assignment-overview',
  'mixed', 'p-styled', 'p-fancy', 'badnest', 'tabstrip', 'crumbs', 'meta', 'prose-div',
  'inline-notrans', 'nested-skip', 'nav-bar', 'inline-flex-prose', 'split-around-pre', 'ruby-p',
  'math-p', 'clamped-p', 'prewrap-div', 'span-trap', 'rtl-heading', 'rtl-para', 'details-reveal',
  'inner-scroller', 'sc-top', 'sc-bottom', 'shadow-host', 'clip-row', 'clip-label', 'clip-inner',
  'clip-tail', 'shell', 'stray', 'shell-p', 'long',
  'sig-row', 'nowrap-card', 'flex-short', 'height-card', 'pre-mixed', 'rtl-mixed',
];

async function measure(page) {
  const data = await page.evaluate((ids) => {
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const regions = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      if (!el) continue;
      regions[id] = {
        rect: rect(el),
        display: getComputedStyle(el).display,
        scrollW: el.scrollWidth,
        scrollH: el.scrollHeight,
        children: el.children.length,
      };
    }
    const wrappers = Array.from(document.querySelectorAll('.ilt-t, [class*="immersive-translate-target-wrapper"]')).filter(
      (e) => !e.parentElement?.closest('.ilt-t, [class*="immersive-translate-target-wrapper"]'),
    );
    const wrapInfo = wrappers.map((w) => {
      let anc = w.parentElement;
      let ancId = '';
      while (anc && !ancId) {
        if (anc.id) ancId = anc.id;
        anc = anc.parentElement;
      }
      const prev = w.previousElementSibling;
      const r = w.getBoundingClientRect();
      return {
        cls: (w.getAttribute('class') || '').replace('notranslate', '').trim().split(/\s+/).slice(0, 3).join(' '),
        ancId,
        prevId: prev?.id || prev?.tagName || '',
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        parentDisplay: w.parentElement ? getComputedStyle(w.parentElement).display : '',
      };
    });
    const perRegionWrappers = {};
    for (const w of wrapInfo) (perRegionWrappers[w.ancId] ??= []).push(w);
    const doc = document.documentElement;
    return {
      regions,
      wrappers: wrapInfo.length,
      perRegionWrappers,
      docOverflowX: Math.max(0, doc.scrollWidth - doc.clientWidth),
      docScrollH: doc.scrollHeight,
      clipRerenders: window.__clipRerenders ?? -1,
      spanTrapWrapperVisible: (() => {
        const el = document.getElementById('span-trap');
        const w = el?.parentElement?.querySelector('.ilt-t, [class*="immersive-translate-target-wrapper"]') || el?.nextElementSibling;
        if (!w) return false;
        const cs = getComputedStyle(w);
        return cs.display !== 'none' && w.getBoundingClientRect().height > 0;
      })(),
      clampedUnlocked: (() => {
        const el = document.getElementById('clamped-p');
        const cs = el ? getComputedStyle(el) : null;
        return { attr: el?.hasAttribute('data-ilt-unclamp') ?? false, lineClamp: cs?.webkitLineClamp ?? '', height: Math.round(el?.getBoundingClientRect().height ?? 0) };
      })(),
    };
  }, IDS);
  data.shadow = await page.evaluate(() => {
    const host = document.getElementById('shadow-host');
    const sr = host?.shadowRoot;
    return { hasRoot: !!sr, wrappers: sr ? sr.querySelectorAll('.ilt-t, [class*="immersive-translate-target-wrapper"]').length : 0 };
  });
  const frame = page.frames().find((f) => f.url().includes('frame.html'));
  data.frame = { found: !!frame, wrappers: frame ? await frame.evaluate(() => document.querySelectorAll('.ilt-t, [class*="immersive-translate-target-wrapper"]').length) : 0 };
  return data;
}

async function interact(page) {
  try {
    await page.click('#details-reveal summary');
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      const s = document.getElementById('inner-scroller');
      if (s) s.scrollTop = s.scrollHeight;
    });
    await page.click('#add-btn');
    await page.waitForTimeout(1500);
  } catch {}
}

const out = {};
{
  const ctx = await launch('fixture', null);
  const page = await ctx.newPage();
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForTimeout(800);
  out.baseline = await measure(page);
  await ctx.close();
}

for (const ext of ['ilt', 'imt']) {
  const ctx = await launch('fixture', ext);
  await configure(ctx, ext);
  const page = await ctx.newPage();
  await page.goto(extensionUrl(ext, URL), { waitUntil: 'load' });
  await scrollThrough(page);
  await waitStable(page, ext, { polls: 120 });
  await interact(page);
  await waitStable(page, ext, { polls: 120 });
  out[ext] = await measure(page);
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `fixture-${ext}.png`), fullPage: true });
  await ctx.close();
  console.log(`${ext} done: ${out[ext].wrappers} wrappers`);
}

server.close();
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'fixture-compare.json'), JSON.stringify(out, null, 2));

const b = out.baseline;
for (const id of IDS) {
  const br = b.regions[id];
  if (!br) continue;
  const line = [`${id.padEnd(20)} base ${String(br.rect.w).padStart(4)}x${String(br.rect.h).padEnd(4)}`];
  for (const ext of ['ilt', 'imt']) {
    const r = out[ext]?.regions[id];
    const wraps = out[ext]?.perRegionWrappers[id]?.length ?? 0;
    if (!r) {
      line.push(`${ext}: -`);
      continue;
    }
    const dw = r.rect.w - br.rect.w;
    const dh = r.rect.h - br.rect.h;
    line.push(`${ext}: ${String(r.rect.w).padStart(4)}x${String(r.rect.h).padEnd(4)} (${dw >= 0 ? '+' : ''}${dw},${dh >= 0 ? '+' : ''}${dh}) wraps=${wraps}`);
  }
  console.log(line.join(' | '));
}
for (const ext of ['ilt', 'imt']) {
  const d = out[ext];
  console.log(
    `${ext}: wrappers=${d.wrappers} docOverflowX=${d.docOverflowX} (base ${b.docOverflowX}) docH=${d.docScrollH} (base ${b.docScrollH}) clipRerenders=${d.clipRerenders} spanTrap=${d.spanTrapWrapperVisible} clamped=${JSON.stringify(d.clampedUnlocked)} shadow=${JSON.stringify(d.shadow)} frame=${JSON.stringify(d.frame)}`,
  );
}
