// Aggregate the runner output into per-site and total comparison tables.
// usage: node tests/compare/analyze.mjs [pairs|align] [site] [count]
import fs from 'node:fs';
import path from 'node:path';
import { OUT } from './common.mjs';

const BASE = path.join(OUT, 'results');
const load = (name) => {
  const p = path.join(BASE, `${name}.json`);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : [];
};
const ilt = load('ilt');
const imt = load('imt');

const fmt = (v) => (v === undefined || v === null ? '-' : String(v));
const pad = (s, n) => String(s).padEnd(n);

console.log(
  'site                | ILT wrap first  stable clip/off/ovlp/ovfX | IMT wrap first  stable clip/off/ovlp/ovfX | codeCJK ILT/IMT',
);
const names = [...new Set([...ilt.map((r) => r.name), ...imt.map((r) => r.name)])];
for (const n of names) {
  const x = ilt.find((r) => r.name === n);
  const y = imt.find((r) => r.name === n);
  const layout = (r) => {
    const m = r?.metrics;
    return m ? `${m.clipped}/${m.offscreen}/${m.overlaps}/${m.docOverflowX}` : '-';
  };
  const code = (r) => (r?.metrics ? `${r.metrics.codeBlocksWithCjk}/${r.metrics.codeBlocks}` : '-');
  console.log(
    `${pad(n, 19)} | ${pad(x?.metrics?.wrappers ?? '-', 4)} ${pad(x?.firstTranslationMs ?? '-', 5)} ${pad(x?.stableMs ?? '-', 6)} ${pad(layout(x), 18)} | ${pad(y?.metrics?.wrappers ?? '-', 4)} ${pad(y?.firstTranslationMs ?? '-', 5)} ${pad(y?.stableMs ?? '-', 6)} ${pad(layout(y), 18)} | ${code(x)} ${code(y)}`,
  );
}

function agg(recs) {
  const ok = recs.filter((r) => r.status === 'ok');
  const sum = (f) => ok.reduce((t, r) => t + (f(r) || 0), 0);
  const med = (f) => {
    const v = ok.map(f).filter((x) => typeof x === 'number').sort((p, q) => p - q);
    return v.length ? v[Math.floor(v.length / 2)] : 0;
  };
  return {
    sites: recs.length,
    ok: ok.length,
    wrappers: sum((r) => r.metrics?.wrappers),
    pairs: sum((r) => r.pairs?.length),
    reqs: sum((r) => r.requestCount),
    srcChars: sum((r) => r.sourceChars),
    medFirst: med((r) => r.firstTranslationMs),
    medStable: med((r) => r.stableMs),
    codeCjk: sum((r) => r.metrics?.codeBlocksWithCjk),
    codeTotal: sum((r) => r.metrics?.codeBlocks),
    clipped: sum((r) => r.metrics?.clipped),
    offscreen: sum((r) => r.metrics?.offscreen),
    overlaps: sum((r) => r.metrics?.overlaps),
    flexDirect: sum((r) => r.metrics?.flexDirect),
    blockInInline: sum((r) => r.metrics?.blockInInline),
    zero: sum((r) => r.metrics?.zero),
    addedHeight: sum((r) => r.metrics?.addedHeight),
    docOverflowX: sum((r) => Math.max(0, r.metrics?.docOverflowX ?? 0)),
  };
}
console.log('\naggregate ILT:', JSON.stringify(agg(ilt)));
console.log('aggregate IMT:', JSON.stringify(agg(imt)));

const stripMarkup = (s) =>
  s
    .replace(/<t\d+>/g, '')
    .replace(/<\/t\d+>/g, '')
    .replace(/\{\{\s*\d+\s*\}\}/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
const norm = (s) => stripMarkup(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

if (process.argv[2] === 'pairs') {
  const site = process.argv[3] ?? names[0];
  const n = process.argv[4] ? +process.argv[4] : 10;
  for (const [label, recs] of [['ILT', ilt], ['IMT', imt]]) {
    const r = recs.find((x) => x.name === site);
    console.log(`\n== ${site} ${label} pairs ==`);
    for (const p of (r?.pairs ?? []).slice(0, n)) console.log(`- ${p.src.replace(/\n/g, ' ⏎ ').slice(0, 200)}\n  → ${p.out.slice(0, 200)}`);
  }
}

if (process.argv[2] === 'align') {
  const site = process.argv[3] ?? names[0];
  const n = process.argv[4] ? +process.argv[4] : 8;
  const x = ilt.find((r) => r.name === site);
  const y = imt.find((r) => r.name === site);
  const xs = (x?.pairs ?? []).map((p) => ({ src: stripMarkup(p.src), out: stripMarkup(p.out) })).filter((p) => p.src.length > 25);
  const yn = (y?.pairs ?? []).map((p) => ({ src: stripMarkup(p.src), out: stripMarkup(p.out), n: norm(p.src) }));
  const used = new Set();
  let shown = 0;
  for (const xp of xs) {
    if (shown >= n) break;
    const xn = norm(xp.src);
    if (xn.length < 25) continue;
    const probe = xn.slice(0, 30);
    let best = null;
    let bestScore = 0;
    yn.forEach((yp, i) => {
      if (used.has(i)) return;
      let score = 0;
      if (yp.n.startsWith(probe) || xn.startsWith(yp.n.slice(0, 30))) score = Math.min(xn.length, yp.n.length) / Math.max(xn.length, yp.n.length);
      else if (yp.n.includes(probe)) score = 0.6;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    if (best !== null && bestScore > 0.5) {
      used.add(best);
      shown++;
      console.log(`\n### ${site} #${shown}\nSRC: ${xp.src.slice(0, 220)}\nILT: ${xp.out.slice(0, 220)}\nIMT: ${yn[best].out.slice(0, 220)}`);
    }
  }
  console.log(`\nmatched ${used.size} / ${xs.length} ILT segments`);
}
