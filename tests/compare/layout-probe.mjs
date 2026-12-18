// Generic layout probe: baseline (plain Edge) vs ILT vs IMT on a local fixture.
// usage: node tests/compare/layout-probe.mjs [compare/torture.html|fixtures/index.html]
import fs from 'node:fs';
import path from 'node:path';
import { launch, configure, extensionUrl, OUT, serveTests, scrollThrough, waitStable, VIEWPORT } from './common.mjs';

const fixture = process.argv[2] ?? 'compare/torture.html';
const PORT = 8898;
const URL = `http://127.0.0.1:${PORT}/${fixture}`;
const server = await serveTests(PORT);

async function measure(page) {
  return page.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('[id]'))
      .filter((el) => {
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && el.getClientRects().length > 0;
      })
      .map((el) => el.id);
    const regions = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      regions[id] = { w: Math.round(r.width), h: Math.round(r.height), display: getComputedStyle(el).display };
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
      const r = w.getBoundingClientRect();
      const pa = w.parentElement;
      return {
        cls: (w.getAttribute('class') || '').replace('notranslate', '').trim().split(/\s+/).slice(0, 3).join(' '),
        ancId,
        prev: w.previousElementSibling?.id || w.previousElementSibling?.tagName || '',
        w: Math.round(r.width),
        h: Math.round(r.height),
        pdisp: pa ? getComputedStyle(pa).display : '',
        zero: r.width === 0 && r.height === 0,
      };
    });
    const perRegion = {};
    for (const w of wrapInfo) (perRegion[w.ancId] ??= []).push(w);
    const doc = document.documentElement;
    return {
      regions,
      wrappers: wrapInfo.length,
      perRegion,
      docOverflowX: Math.max(0, doc.scrollWidth - doc.clientWidth),
      docH: doc.scrollHeight,
    };
  });
}

const out = { viewport: VIEWPORT, fixture };
{
  const ctx = await launch('layout', null);
  const page = await ctx.newPage();
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForTimeout(600);
  out.baseline = await measure(page);
  await ctx.close();
}

for (const ext of ['ilt', 'imt']) {
  const ctx = await launch('layout', ext);
  await configure(ctx, ext);
  const page = await ctx.newPage();
  await page.goto(extensionUrl(ext, URL), { waitUntil: 'load' });
  await scrollThrough(page);
  await waitStable(page, ext, { polls: 120 });
  await page.waitForTimeout(1200);
  out[ext] = await measure(page);
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${path.basename(fixture, '.html')}-${ext}.png`), fullPage: true });
  await ctx.close();
  console.log(`${ext}: ${out[ext].wrappers} wrappers`);
}
server.close();
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(
  path.join(OUT, `probe-${fixture.replace(/\W+/g, '-')}.json`),
  JSON.stringify(out, null, 2),
);

const b = out.baseline;
const ids = Object.keys(b.regions);
console.log('\nid                    base       | ilt                      | imt');
for (const id of ids) {
  const br = b.regions[id];
  const cells = ['ilt', 'imt'].map((ext) => {
    const r = out[ext].regions[id];
    const ws = out[ext].perRegion[id] ?? [];
    if (!r) return '-';
    const dw = r.w - br.w;
    const dh = r.h - br.h;
    const changed = Math.abs(dw) > 2 || Math.abs(dh) > 2;
    const sample = ws.slice(0, 2).map((x) => `[${x.cls}]${x.zero ? 'ZERO' : ''}@${x.pdisp}`).join('');
    return `${changed ? '*' : ' '}${r.w}x${r.h} (${dw >= 0 ? '+' : ''}${dw},${dh >= 0 ? '+' : ''}${dh}) w=${ws.length}${ws.length ? ' ' + sample : ''}`;
  });
  console.log(`${id.padEnd(21)} ${String(br.w + 'x' + br.h).padEnd(10)} | ${cells[0].padEnd(40)} | ${cells[1]}`);
}
for (const ext of ['ilt', 'imt']) {
  const d = out[ext];
  console.log(`${ext}: wrappers=${d.wrappers} docOverflowX=${d.docOverflowX} (base ${b.docOverflowX}) docH=${d.docH} (base ${b.docH})`);
}
