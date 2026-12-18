// Fair layout probe: uses the effective rect (union of descendant rects when the outer wrapper
// is zero-size), strict block-in-inline, and sibling overlaps.
// usage: node tests/compare/probe-layout-fair.mjs [sites,comma,separated]
import fs from 'node:fs';
import path from 'node:path';
import { launch, configure, extensionUrl, OUT, waitStable, WRAP_SEL } from './common.mjs';
import { pickSites, FAIR_SITES } from './sites.mjs';

const sites = pickSites(process.env.SITES || FAIR_SITES.join(','));
const out = {};

for (const ext of ['ilt', 'imt']) {
  const ctx = await launch('fair', ext);
  await configure(ctx, ext);
  out[ext] = {};
  for (const [name, raw] of sites) {
    const page = await ctx.newPage();
    try {
      await page.goto(extensionUrl(ext, raw), { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      // Scroll through the page so lazy translation sees everything, then expand deferred output.
      await page.evaluate(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let y = 0; y < document.documentElement.scrollHeight; y += 500) {
          window.scrollTo(0, y);
          await sleep(120);
        }
        window.scrollTo(0, 0);
      });
      await waitStable(page, ext, { polls: 90 });
      const m = await page.evaluate(
        ({ extName, sel }) => {
          const all = Array.from(document.querySelectorAll(sel)).filter(
            (e) => !e.parentElement?.closest(sel),
          );
          const eff = (w) => {
            const r = w.getBoundingClientRect();
            if (r.width && r.height) return r;
            let box = null;
            for (const el of w.querySelectorAll('*')) {
              const q = el.getBoundingClientRect();
              if (!q.width || !q.height) continue;
              box = box
                ? { left: Math.min(box.left, q.left), top: Math.min(box.top, q.top), right: Math.max(box.right, q.right), bottom: Math.max(box.bottom, q.bottom) }
                : { left: q.left, top: q.top, right: q.right, bottom: q.bottom };
            }
            return box ? { ...box, width: box.right - box.left, height: box.bottom - box.top } : null;
          };
          let zeroOuter = 0;
          let noRect = 0;
          let overlap = 0;
          let clipped = 0;
          let offscreen = 0;
          let blockInInline = 0;
          const vw = document.documentElement.clientWidth;
          for (const w of all) {
            const raw = w.getBoundingClientRect();
            if (!raw.width || !raw.height) zeroOuter++;
            const r = eff(w);
            if (!r) {
              noRect++;
              continue;
            }
            if (r.right > vw + 2 || r.left < -2) offscreen++;
            const cs = getComputedStyle(w);
            const pa = w.parentElement;
            if (pa && cs.display !== 'inline' && getComputedStyle(pa).display === 'inline') blockInInline++;
            let p = pa;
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
            if (pa) {
              for (const sib of pa.children) {
                if (sib === w || sib.contains(w) || w.contains(sib)) continue;
                const sr = sib.getBoundingClientRect();
                if (!sr.width || !sr.height) continue;
                const ox = Math.min(r.right, sr.right) - Math.max(r.left, sr.left);
                const oy = Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top);
                if (ox > 4 && oy > 4 && ox * oy > 0.3 * Math.min(r.width * r.height, sr.width * sr.height)) {
                  overlap++;
                  break;
                }
              }
            }
          }
          return {
            wrappers: all.length,
            zeroOuter,
            noRect,
            overlap,
            clipped,
            offscreen,
            blockInInline,
            docOverflowX: Math.max(0, document.documentElement.scrollWidth - vw),
          };
        },
        { extName: ext, sel: WRAP_SEL[ext] },
      );
      out[ext][name] = m;
      console.log(`${ext.padEnd(4)} ${name.padEnd(14)} ${JSON.stringify(m)}`);
    } finally {
      await page.close().catch(() => {});
    }
  }
  await ctx.close();
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'fair.json'), JSON.stringify(out, null, 2));
