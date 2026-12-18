// W2.1 diagnostic: dump computed styles for wrappers that overlap siblings or push the document wider.
// usage: node tests/compare/inspect-overlaps.mjs <url> [screenshot-name]
import fs from 'node:fs';
import path from 'node:path';
import { launch, configure, extensionUrl, OUT, scrollThrough, waitStable } from './common.mjs';

const raw = process.argv[2];
if (!raw) {
  console.error('usage: node tests/compare/inspect-overlaps.mjs <url>');
  process.exit(1);
}
const ext = process.env.EXT || 'ilt';
const ctx = await launch('inspect', ext);
await configure(ctx, ext);
const page = await ctx.newPage();
await page.goto(extensionUrl(ext, raw), { waitUntil: 'domcontentloaded', timeout: 60000 });
await scrollThrough(page);
await waitStable(page, ext, { polls: 90 });
await page.waitForTimeout(1000);

const report = await page.evaluate(() => {
  const sel = '.ilt-t, [class*="immersive-translate-target-wrapper"]';
  const all = Array.from(document.querySelectorAll(sel)).filter((e) => !e.parentElement?.closest(sel));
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
  const style = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName,
      id: el.id || '',
      cls: (el.getAttribute('class') || '').slice(0, 80),
      display: cs.display,
      position: cs.position,
      whiteSpace: cs.whiteSpace,
      overflowX: cs.overflowX,
      overflowY: cs.overflowY,
      width: cs.width,
      maxWidth: cs.maxWidth,
      minWidth: cs.minWidth,
      flex: cs.flex,
      flexDirection: cs.flexDirection,
      flexWrap: cs.flexWrap,
      justifyContent: cs.justifyContent,
      gap: cs.gap,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    };
  };
  const overlaps = [];
  for (const w of all) {
    const r = eff(w);
    const pa = w.parentElement;
    if (!r || !pa) continue;
    for (const sib of pa.children) {
      if (sib === w || sib.contains(w) || w.contains(sib)) continue;
      const sr = sib.getBoundingClientRect();
      if (!sr.width || !sr.height) continue;
      const ox = Math.min(r.right, sr.right) - Math.max(r.left, sr.left);
      const oy = Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top);
      if (ox > 4 && oy > 4 && ox * oy > 0.3 * Math.min(r.width * r.height, sr.width * sr.height)) {
        overlaps.push({
          wrapper: style(w),
          parent: style(pa),
          sibling: style(sib),
          grandparent: style(pa.parentElement),
          source: style(w.previousElementSibling),
        });
        break;
      }
    }
  }
  const vw = document.documentElement.clientWidth;
  const wide = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width && r.right > vw + 2) {
      const info = style(el);
      if (info && (el.classList.contains('ilt-t') || el.closest('.ilt-t') || el.querySelector('.ilt-t'))) wide.push(info);
    }
  }
  return {
    url: location.href,
    wrappers: all.length,
    overlapCount: overlaps.length,
    overlaps: overlaps.slice(0, 12),
    docOverflowX: Math.max(0, document.documentElement.scrollWidth - vw),
    wide: wide.slice(0, 12),
  };
});

fs.mkdirSync(OUT, { recursive: true });
const name = process.argv[3] || 'inspect';
await page.screenshot({ path: path.join(OUT, `${name}.png`) });
fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(report, null, 2));
console.log(
  JSON.stringify({ url: report.url, wrappers: report.wrappers, overlapCount: report.overlapCount, docOverflowX: report.docOverflowX, wide: report.wide.length }, null, 2),
);
for (const o of report.overlaps.slice(0, 4)) {
  console.log(
    JSON.stringify(
      {
        wrapper: { rect: o.wrapper.rect, display: o.wrapper.display, text: o.wrapper.text },
        parent: { tag: o.parent.tag, cls: o.parent.cls, display: o.parent.display, whiteSpace: o.parent.whiteSpace, gap: o.parent.gap, flexDirection: o.parent.flexDirection, width: o.parent.width, overflowX: o.parent.overflowX },
        sibling: { tag: o.sibling.tag, cls: o.sibling.cls, rect: o.sibling.rect, display: o.sibling.display, position: o.sibling.position, whiteSpace: o.sibling.whiteSpace, width: o.sibling.width },
        source: o.source && { tag: o.source.tag, display: o.source.display, whiteSpace: o.source.whiteSpace, width: o.source.width, flex: o.source.flex },
      },
      null,
      2,
    ),
  );
}
for (const w of report.wide.slice(0, 6)) {
  console.log(
    JSON.stringify({ wide: { tag: w.tag, cls: w.cls, rect: w.rect, display: w.display, whiteSpace: w.whiteSpace, overflowX: w.overflowX, width: w.width, text: w.text } }),
  );
}
await ctx.close();
