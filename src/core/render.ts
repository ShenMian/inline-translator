import { dirForLang } from '../lib/lang';
import type { StyleId } from '../lib/settings';
import { GROUP_CLASS, isOurs, MARK, safeMatches, tagOf, winOf, WRAPPER_CLASS } from './filter';
import type { Paragraph } from './types';
import { INLINE_LEVEL_DISPLAYS, textCarrier } from './walk';

// Translation typography matches the original: all text properties inherit; no dimming or
// weight resets. Decorative themes are opt-in.
const BASE_CSS = `
.ilt-t{display:inline;unicode-bidi:isolate;font:inherit;color:inherit;letter-spacing:inherit;word-spacing:inherit;text-align:inherit;text-transform:inherit;text-indent:inherit;border:0;background:none;float:none;position:static;width:auto;height:auto;margin:0;padding:0;white-space:normal;overflow-wrap:anywhere;}
.ilt-g{display:inline;font:inherit;color:inherit;}
.ilt-i{unicode-bidi:isolate;}
.ilt-t.ilt-block{display:block;margin-top:.3em;}
.ilt-t.ilt-inline{margin-inline-start:.45em;}
.ilt-s{font-size:0;line-height:0;white-space:pre;}
.ilt-p{display:inline-block;box-sizing:border-box;width:.7em;height:.7em;margin-inline-start:.45em;vertical-align:middle;border:.14em solid currentColor;border-top-color:transparent;border-radius:50%;opacity:.5;pointer-events:none;animation:ilt-spin .8s linear infinite;}
@keyframes ilt-spin{to{transform:rotate(1turn);}}
@media (prefers-reduced-motion:reduce){.ilt-p{animation:none;border-top-color:currentColor;opacity:.35;}}
.ilt-p-sk{display:block;margin-top:.3em;}
.ilt-p-sk.ilt-inline{display:inline-block;margin-top:0;margin-inline-start:.45em;vertical-align:middle;}
.ilt-p-l{display:block;border-radius:3px;background:linear-gradient(90deg,rgba(128,128,128,.16) 25%,rgba(128,128,128,.32) 37%,rgba(128,128,128,.16) 63%);background-size:400% 100%;animation:ilt-shimmer 1.4s ease infinite;}
@keyframes ilt-shimmer{0%{background-position:100% 0;}100%{background-position:0 0;}}
@media (prefers-reduced-motion:reduce){.ilt-p-l{animation:none;}}
.ilt-t img,.ilt-t svg{display:inline;max-width:100%;vertical-align:middle;}
[data-ilt-unclamp]{-webkit-line-clamp:unset!important;line-clamp:unset!important;max-height:none!important;}
`;

// Text-level themes decorate the inline .ilt-i inner span so they fragment per line on block
// paragraphs; box-level themes dress the .ilt-t wrapper, shrink-wrapped via inline-block.
// mask/opacity reveal on hover.
const STYLE_CSS: Record<StyleId, string> = {
  none: '',
  underline: `.ilt-i{border-bottom:1px solid #72ece9;}`,
  dashed: `.ilt-i{background:linear-gradient(to right,#59c1bd 0%,#59c1bd 50%,transparent 50%,transparent 100%) repeat-x left bottom;background-size:8px 2px;padding-bottom:2px;}`,
  dotted: `.ilt-i{background-image:linear-gradient(to right,#94a3b8 30%,rgba(255,255,255,0) 0%);background-position:bottom;background-size:5px 1px;background-repeat:repeat-x;padding-bottom:3px;}`,
  wavy: `.ilt-i{text-decoration:underline;text-decoration-color:#72ece9;text-decoration-style:wavy;}`,
  highlight: `.ilt-i{background:#ffff00;box-decoration-break:clone;-webkit-box-decoration-break:clone;}`,
  blockquote: `.ilt-t.ilt-block{display:block;width:fit-content;border-inline-start:4px solid #cc3355;padding-block:4px;padding-inline-start:12px;margin-top:4px;margin-bottom:4px;}`,
  solidBorder: `.ilt-t.ilt-block{display:block;width:fit-content;border:1px solid #94a3b8;padding:6px;margin-top:2px;}.ilt-t.ilt-inline{border:1px solid #94a3b8;padding:2px;}`,
  paper: `.ilt-t.ilt-block{display:block;width:fit-content;margin:8px 0;box-shadow:rgba(0,0,0,.24) 0 3px 8px;padding:16px 32px;}`,
  background: `.ilt-t.ilt-block{display:block;width:fit-content;margin:8px 0;background:rgba(219,175,175,.12);border-radius:4px;padding:12px;}.ilt-t.ilt-inline .ilt-i{background:rgba(219,175,175,.12);padding-left:6px;padding-right:6px;box-decoration-break:clone;-webkit-box-decoration-break:clone;}`,
  dividingLine: `.ilt-t.ilt-block::before{content:"";display:block;max-width:80px;width:10%;border-top:1px dashed #94a3b8;padding-top:8px;}.ilt-t.ilt-inline::before{content:"";border-inline-start:1px dashed #94a3b8;height:16px;max-height:16px;padding-inline-start:8px;}`,
  mask: `.ilt-i{display:inline-block;filter:blur(5px);transition:filter .3s ease;border-radius:10px;}.ilt-i:hover{filter:none;}`,
  opacity: `.ilt-i{display:inline-block;filter:opacity(.1);transition:filter .3s ease;border-radius:10px;}.ilt-i:hover{filter:none;}`,
  weakening: `.ilt-t{opacity:.618;}`,
  grey: `.ilt-i{color:#2f4f4f;}`,
  italic: `.ilt-i{font-style:italic;}`,
  bold: `.ilt-i{font-weight:bold;}`,
};

/** Base + theme CSS, shared by page injection and the popup's live preview. */
export function styleCss(style: StyleId): string {
  return BASE_CSS + STYLE_CSS[style];
}

export function injectStyles(root: Document | ShadowRoot, ruleCss: string, style: StyleId): () => void {
  const css = styleCss(style) + ruleCss;
  // Constructed sheets must use the target document's own realm constructor (sharing across documents
  // is rejected, and Firefox Xray wrappers forbid assigning content-script arrays to adoptedStyleSheets)
  const doc = root.nodeType === Node.DOCUMENT_NODE ? (root as Document) : (root as ShadowRoot).ownerDocument;
  const SheetCtor = doc?.defaultView?.CSSStyleSheet;
  if (SheetCtor && 'adoptedStyleSheets' in root) {
    try {
      const sheet = new SheetCtor();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      return () => {
        try {
          root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet);
        } catch {
          /* root already torn down */
        }
      };
    } catch {
      /* fall through to <style> element */
    }
  }
  const el = (doc ?? document).createElement('style');
  el.setAttribute('data-ilt-style', '');
  el.textContent = css;
  // Cross-realm (iframe) documents cannot be tested with instanceof
  const parent = root.nodeType === Node.DOCUMENT_NODE ? ((root as Document).head ?? (root as Document).documentElement) : root;
  parent.appendChild(el);
  return () => el.remove();
}

/** The run's text styles may live on a descendant of the insertion point (e.g. YouTube's
 *  <yt-attributed-string><span>…</span></yt-attributed-string> inside a 10px expander div):
 *  copy the text carrier's properties that differ from the wrapper's inheritance source. */
const TEXT_PROPS = [
  'font-size', 'font-family', 'font-weight', 'font-style', 'font-variant',
  'line-height', 'letter-spacing', 'word-spacing', 'color',
  'text-align', 'text-transform', 'text-indent', 'text-decoration-line',
];

function matchSourceStyle(w: HTMLElement, p: Paragraph): void {
  const el = textCarrier(p.nodes);
  const parent = p.anchor.parentNode;
  if (!el || !parent || parent.nodeType !== Node.ELEMENT_NODE) return;
  const win = winOf(el);
  const cs = win.getComputedStyle(el);
  const ps = win.getComputedStyle(parent as Element);
  for (const prop of TEXT_PROPS) {
    const v = cs.getPropertyValue(prop);
    if (v !== ps.getPropertyValue(prop)) w.style.setProperty(prop, v);
  }
}

/** Label-like units: translation follows inline on the same line to the right of the original,
 *  avoiding block-in-inline-flow stacking; longer headings and prose paragraphs get their own line. */
const ALWAYS_CHROME_SEL = 'nav,aside,[role="navigation"],[role="banner"],[role="contentinfo"]';
const SECTIONING_CONTENT_SEL = 'article,main,[role="main"],section';
const FLEX_DISPLAYS = new Set([
  'flex', 'inline-flex', 'grid', 'inline-grid',
  'table-row', 'table-row-group', 'table-header-group', 'table-footer-group',
]);
/** Overflow values that clip content: translating inside such a box feeds its resize/measure loop. */
const CLIP_OVERFLOWS = new Set(['hidden', 'clip']);
const INLINE_UI_SEL =
  'button,label,summary,legend,option,[role="button"],[role="tab"],[role="menuitem"],[role="option"],[role="switch"]';
/** Dedicated prose paragraphs always stack on a new line so short dialogue/CJK lines keep even rhythm. */
const PROSE_TAGS = new Set(['P', 'BLOCKQUOTE', 'DD', 'FIGCAPTION']);

const INLINE_MAX_CHARS = 24;
const INLINE_MAX_WORDS = 4;
const INLINE_MAX_CJK = 12;

/** Shrink-wrapped inline boxes that hold a whole row cell (table cells, list items). */
const CELL_DISPLAYS = new Set(['inline-block', 'inline-table', 'inline-list-item']);

/** Walk up across shadow boundaries. Per HTML5, <header>/<footer> inside <article>/<main>/<section>
 *  are sectioning headers rather than site-wide chrome banners. */
function inChrome(el: Element): boolean {
  let node: Element | null = el;
  while (node) {
    if (node.closest(ALWAYS_CHROME_SEL)) return true;
    const hf = node.closest('header,footer');
    if (hf && !hf.parentElement?.closest(SECTIONING_CONTENT_SEL)) return true;
    const root = node.getRootNode();
    node = root.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? (root as ShadowRoot).host : null;
  }
  return false;
}

function inInlineUi(el: Element): boolean {
  let node: Element | null = el;
  while (node) {
    if (node.closest(INLINE_UI_SEL)) return true;
    const root = node.getRootNode();
    node = root.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? (root as ShadowRoot).host : null;
  }
  return false;
}

function isShortInlineText(text: string): boolean {
  if (text.includes('\n') || text.length > INLINE_MAX_CHARS || /[.!?。！？]$/.test(text)) return false;
  const cjk = (text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) ?? []).length;
  if (cjk > INLINE_MAX_CJK) return false;
  return text.trim().split(/\s+/).length <= INLINE_MAX_WORDS;
}

/** A run made of several text-bearing pieces (label + value) inside one shrink-wrapped cell.
 *  Appending its translation inline would widen the cell and reflow the row around it. */
function isStructuredCell(p: Paragraph, cs: CSSStyleDeclaration): boolean {
  if (!CELL_DISPLAYS.has(cs.display)) return false;
  const hasText = /[\p{L}\p{N}]/u;
  let pieces = 0;
  for (const n of p.nodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      if (hasText.test(n.nodeValue ?? '')) pieces++;
    } else if (hasText.test((n as Element).textContent ?? '')) {
      pieces++;
    }
    if (pieces > 1) return true;
  }
  return false;
}

function isInlineUnit(p: Paragraph, blockSel = '', inlineSel = ''): boolean {
  const r = p.root;
  if (blockSel && safeMatches(r, blockSel)) return false;
  if (inlineSel && safeMatches(r, inlineSel)) return true;
  if (inInlineUi(r) || inChrome(r)) return true;
  const tag = tagOf(r);
  const win = winOf(r);
  const cs = win.getComputedStyle(r);
  if (isStructuredCell(p, cs)) return false;
  if (FLEX_DISPLAYS.has(cs.display) || cs.whiteSpace === 'nowrap') return true;
  if (PROSE_TAGS.has(tag) || (p.preWhitespace && p.text.includes('\n'))) return false;
  if (!isShortInlineText(p.text)) return false;
  if (INLINE_LEVEL_DISPLAYS.has(cs.display)) return true;
  return p.nodes.every(
    (n) => n.nodeType === Node.TEXT_NODE || INLINE_LEVEL_DISPLAYS.has(win.getComputedStyle(n as Element).display),
  );
}

const UNCLAMP_STOP = new Set(['BODY', 'HTML', 'MAIN', 'ARTICLE', 'SECTION', 'NAV', 'HEADER', 'FOOTER', 'ASIDE']);

function unclampAncestors(p: Paragraph): void {
  if (inChrome(p.root)) return;
  const win = winOf(p.root);
  let cur: Element | null = p.root;
  for (let depth = 0; cur && depth < 3; depth++, cur = cur.parentElement) {
    if (UNCLAMP_STOP.has(tagOf(cur))) break;
    const cs = win.getComputedStyle(cur);
    if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none' && cs.webkitLineClamp !== '0') {
      cur.setAttribute('data-ilt-unclamp', '');
      (p.unclamped ??= []).push(cur);
    }
  }
}

function needsSlotGroup(p: Paragraph, parent: Node): parent is Element {
  if (parent.nodeType !== Node.ELEMENT_NODE) return false;
  const el = parent as Element;
  if (el.classList.contains(GROUP_CLASS)) return false;
  if (!p.nodes.every((n) => n.parentNode === el)) return false;
  const cs = winOf(el).getComputedStyle(el);
  const disp = cs.display;
  const isFlex = disp === 'flex' || disp === 'inline-flex';
  const isGrid = disp === 'grid' || disp === 'inline-grid';
  if (!isFlex && !isGrid) return false;
  if (isFlex && cs.flexDirection.startsWith('column')) return true;
  if (isGrid || /space-(between|around|evenly)/.test(cs.justifyContent)) {
    const inRun = new Set(p.nodes);
    for (const c of el.childNodes) {
      if (inRun.has(c) || isOurs(c)) continue;
      if (c.nodeType === Node.ELEMENT_NODE || /\S/.test(c.nodeValue ?? '')) return true;
    }
  }
  return false;
}

/** Clipped paragraph boxes (InstUI TruncateText, CSS ellipsis) are measured by the host and
 *  re-rendered when our node changes their width. Keep the insertion outside such a box so the
 *  host cannot drop our node and the translation does not feed a resize loop. */
function insertionSpot(p: Paragraph): { parent: Node; after: Node } | null {
  const parent = p.anchor.parentNode;
  if (!parent) return null;
  const root = p.root;
  const parentEl = root.parentElement;
  if (
    parentEl &&
    root !== root.ownerDocument?.body &&
    root !== root.ownerDocument?.documentElement &&
    !FLEX_DISPLAYS.has(winOf(parentEl).getComputedStyle(parentEl).display)
  ) {
    const cs = winOf(root).getComputedStyle(root);
    if (CLIP_OVERFLOWS.has(cs.overflowX) || CLIP_OVERFLOWS.has(cs.overflowY) || cs.textOverflow === 'ellipsis') {
      // A clipped root that is itself the sole child of a flex/grid item would grow that item when
      // the wrapper is inserted inside it; keep the wrapper as a sibling slot next to that item.
      // Multi-child containers (e.g. an article body whose first <p> uses overflow:clip for drop-cap
      // containment) must keep the wrapper right after `root` to preserve order and avoid extra flex columns.
      const grand = parentEl.parentElement;
      if (
        grand &&
        grand !== root.ownerDocument?.body &&
        FLEX_DISPLAYS.has(winOf(grand).getComputedStyle(grand).display) &&
        Array.from(parentEl.childNodes).every(
          (c) => c === root || isOurs(c) || (c.nodeType !== Node.ELEMENT_NODE && !/\S/.test(c.nodeValue ?? '')),
        )
      ) {
        return { parent: grand, after: parentEl };
      }
      return { parent: parentEl, after: root };
    }
  }
  // Shrink-to-fit inline-flex/inline-grid labels (chips, status badges) would resize themselves
  // if the translation lived inside them; put it right next to the label instead.
  const rootCs = winOf(root).getComputedStyle(root);
  if (!inInlineUi(root) && !inChrome(root)) {
    if ((rootCs.display === 'inline-flex' || rootCs.display === 'inline-grid') && parentEl) {
      return { parent: parentEl, after: root };
    }
    let up = root.parentElement;
    for (let i = 0; up && i < 2; i++, up = up.parentElement) {
      const d = winOf(up).getComputedStyle(up).display;
      if (d === 'inline-flex' || d === 'inline-grid') {
        const upParent = up.parentElement;
        if (upParent) return { parent: upParent, after: up };
        break;
      }
      if (!FLEX_DISPLAYS.has(d)) break;
    }
  }
  return { parent, after: p.anchor };
}

/** Whether the translation lands outside `p.root` (clipped/measured host) rather than after the
 *  anchor. Such hosts re-render on width changes, so an in-flow pending indicator must be skipped. */
export function hasExternalSpot(p: Paragraph): boolean {
  const spot = insertionSpot(p);
  return !!spot && spot.after !== p.anchor;
}

/** Create the pending placeholder and insert it at the translation spot, or null when one is
 *  already in place. `build` fills the element before insertion, so observers see one populated
 *  insert instead of an empty node followed by appends. */
function mountPending(p: Paragraph, className: string, build?: (el: HTMLElement) => void): HTMLElement | null {
  if (p.pending?.isConnected) return null;
  const spot = insertionSpot(p);
  if (!spot) return null;
  if (isPendingEl(spot.after.nextSibling)) return null;
  const doc = spot.parent.ownerDocument ?? document;
  const el = doc.createElement('font');
  el.className = className;
  el.setAttribute('translate', 'no');
  el.setAttribute('aria-hidden', 'true');
  (el as unknown as Record<string, unknown>)[MARK] = true;
  build?.(el);
  spot.parent.insertBefore(el, spot.after.nextSibling);
  p.pending = el;
  return el;
}

/** Text-less spinner at the translation's future spot while a request is in flight. Carries MARK +
 *  notranslate so walkers, observers and host translators all leave it alone; no .ilt-t class so
 *  wrapper counting/typography stay reserved for finished translations. */
export function renderPending(p: Paragraph): void {
  mountPending(p, 'ilt-p notranslate');
}

function isPendingEl(node: Node | null): boolean {
  return (
    !!node &&
    node.nodeType === Node.ELEMENT_NODE &&
    ((node as Element).classList.contains('ilt-p') || (node as Element).classList.contains('ilt-p-sk'))
  );
}

export interface PendingLine {
  width: number;
  height: number;
}

/** Source line boxes of a paragraph run, merged per visual line: the skeleton reserves exactly the
 *  space the original occupies, last line partial. Read-only; callers batch reads before writes. */
export function measureLines(nodes: Node[], anchor: Node): PendingLine[] {
  const doc = anchor.ownerDocument ?? document;
  const range = doc.createRange();
  range.setStartBefore(nodes[0]!);
  range.setEndAfter(anchor);
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
  const merged: { top: number; left: number; right: number; height: number }[] = [];
  for (const r of rects) {
    const m = merged.find((x) => Math.abs(x.top - r.top) < 2);
    if (m) {
      m.left = Math.min(m.left, r.left);
      m.right = Math.max(m.right, r.right);
      m.height = Math.max(m.height, r.height);
    } else {
      merged.push({ top: r.top, left: r.left, right: r.right, height: r.height });
    }
  }
  return merged.map((m) => ({ width: m.right - m.left, height: m.height }));
}

/** Source-size skeleton: one shimmer bar per source line, same widths/line heights. */
export function renderPendingSkeleton(p: Paragraph, lines: PendingLine[], blockSel = '', inlineSel = ''): void {
  if (!lines.length) return;
  const inline = isInlineUnit(p, blockSel, inlineSel);
  const use = inline ? lines.slice(0, 1) : lines;
  mountPending(p, `ilt-p-sk notranslate${inline ? ' ilt-inline' : ''}`, (w) => {
    const doc = w.ownerDocument;
    use.forEach((l, i) => {
      const bar = doc.createElement('font');
      bar.className = 'ilt-p-l';
      const barH = Math.max(4, Math.round(l.height * 0.62));
      bar.style.width = `${Math.round(l.width)}px`;
      bar.style.height = `${barH}px`;
      bar.style.marginBottom = i === use.length - 1 ? '0px' : `${Math.max(0, Math.round(l.height - barH))}px`;
      w.append(bar);
    });
  });
}

export function removePending(p: Paragraph): void {
  p.pending?.remove();
  p.pending = undefined;
}

/** Whether `w` exceeds any clipping ancestor, used to test a layout tweak before committing it. */
function isClippedByAncestor(w: HTMLElement): boolean {
  const doc = w.ownerDocument ?? document;
  const body = doc.body;
  const html = doc.documentElement;
  if (!body || !html) return false;
  const wr = w.getBoundingClientRect();
  let p = w.parentElement;
  for (let depth = 0; p && p !== body && p !== html && depth < 12; depth++, p = p.parentElement) {
    const cs = winOf(p).getComputedStyle(p);
    const clipX = CLIP_OVERFLOWS.has(cs.overflowX);
    const clipY = CLIP_OVERFLOWS.has(cs.overflowY);
    if (!clipX && !clipY) continue;
    const r = p.getBoundingClientRect();
    if (
      (clipY && (wr.bottom > r.bottom + 1 || wr.top < r.top - 1)) ||
      (clipX && (wr.right > r.right + 1 || wr.left < r.left - 1))
    ) {
      return true;
    }
  }
  return false;
}

/** If the wrapper landed inside a clipping ancestor (fixed-height card/hero, carousel slide),
 *  move it right after that ancestor (and outside its flex/grid container) so it stays visible.
 *  Runs only after an overflow:hidden/clip ancestor is actually found, avoiding layout reads for
 *  the common unclipped case. */
function relocateClipped(w: HTMLElement): void {
  const doc = w.ownerDocument ?? document;
  const body = doc.body;
  const html = doc.documentElement;
  if (!body || !html) return;
  for (let step = 0; step < 3; step++) {
    let cur = w.parentElement;
    let depth = 0;
    let hasClipAncestor = false;
    while (cur && cur !== body && cur !== html && depth < 6) {
      const cs = winOf(cur).getComputedStyle(cur);
      if (CLIP_OVERFLOWS.has(cs.overflowX) || CLIP_OVERFLOWS.has(cs.overflowY)) {
        hasClipAncestor = true;
        break;
      }
      cur = cur.parentElement;
      depth++;
    }
    if (!hasClipAncestor) return;
    const wr = w.getBoundingClientRect();
    let culprit: Element | null = null;
    let p: Element | null = cur;
    let d = 0;
    while (p && p !== body && p !== html && d < 6) {
      const cs = winOf(p).getComputedStyle(p);
      const clipX = CLIP_OVERFLOWS.has(cs.overflowX);
      const clipY = CLIP_OVERFLOWS.has(cs.overflowY);
      if (clipX || clipY) {
        const r = p.getBoundingClientRect();
        if (
          (clipY && (wr.bottom > r.bottom + 1 || wr.top < r.top - 1)) ||
          (clipX && (wr.right > r.right + 1 || wr.left < r.left - 1))
        ) {
          culprit = p;
          break;
        }
      }
      p = p.parentElement;
      d++;
    }
    if (!culprit) return;
    // Short inline labels inside tight fixed-width parents (tab strips with padded links) wrap
    // onto a second line that spills out of the clip box. Keeping the translation on the label's
    // line often fits within the parent's padding; only relocate when nowrap is still clipped.
    if (w.classList.contains('ilt-inline') && w.style.whiteSpace !== 'nowrap') {
      const prev = w.style.whiteSpace;
      w.style.whiteSpace = 'nowrap';
      if (!isClippedByAncestor(w)) return;
      w.style.whiteSpace = prev;
    }
    let target = culprit;
    while (target.parentElement && target.parentElement !== body && target.parentElement !== html) {
      const pd = winOf(target.parentElement).getComputedStyle(target.parentElement).display;
      if (FLEX_DISPLAYS.has(pd)) target = target.parentElement;
      else break;
    }
    const targetParent = target.parentElement;
    if (!targetParent) return;
    targetParent.insertBefore(w, target.nextSibling);
  }
}

export function renderTranslation(p: Paragraph, nodes: Node[], lang: string, blockSel = '', inlineSel = ''): void {
  removeWrapper(p);
  const spot = insertionSpot(p);
  if (!spot) return;
  const { parent, after } = spot;
  const doc = parent.ownerDocument ?? document;
  // Use <font> rather than <span> so host CSS rules like `a > span` or `.btn > span` never match us
  const w = doc.createElement('font');
  w.className = `${WRAPPER_CLASS} notranslate`;
  w.setAttribute('translate', 'no');
  w.setAttribute('lang', lang);
  (w as unknown as Record<string, unknown>)[MARK] = true;
  const dir = dirForLang(lang);
  const rootCs = winOf(p.root).getComputedStyle(p.root);
  if (p.preWhitespace) w.style.whiteSpace = p.preWhitespace === 'pre' ? 'pre-wrap' : p.preWhitespace;
  // Inline inner element: text-level themes fragment per line even on block paragraphs,
  // and dir + unicode-bidi:isolate keep mixed LTR/RTL runs from scrambling surrounding flow.
  const inner = doc.createElement('font');
  inner.className = 'ilt-i';
  inner.setAttribute('dir', dir);
  inner.append(...nodes);
  w.append(inner);
  matchSourceStyle(w, p);
  const inline = isInlineUnit(p, blockSel, inlineSel);
  if (inline) {
    w.classList.add('ilt-inline');
    if (!/\s$/.test(p.anchor.textContent ?? '')) {
      const sep = doc.createElement('font');
      sep.className = 'ilt-s';
      sep.textContent = ' ';
      w.prepend(sep);
    }
  } else {
    w.classList.add('ilt-block');
    w.setAttribute('dir', dir);
    if (rootCs.direction !== dir) {
      const ta = w.style.textAlign || rootCs.textAlign;
      if (ta === 'left' || ta === 'right' || ta === 'start') {
        w.style.textAlign = 'start';
        if (dir === 'rtl') w.style.marginLeft = 'auto';
        else w.style.marginRight = 'auto';
      }
    }
  }
  unclampAncestors(p);
  const grouped = after === p.anchor && inline && needsSlotGroup(p, parent);
  let flexBox: Element | null = null;
  let flexBaseline: { height: number; scrollWidth: number } | null = null;
  if (inline && !grouped && !inInlineUi(p.root) && !inChrome(p.root)) {
    const fp = p.root.parentElement;
    if (fp && FLEX_DISPLAYS.has(winOf(fp).getComputedStyle(fp).display)) {
      flexBox = fp;
      flexBaseline = { height: fp.getBoundingClientRect().height, scrollWidth: fp.scrollWidth };
    }
  }
  if (grouped) {
    const g = doc.createElement('font');
    g.className = GROUP_CLASS;
    parent.insertBefore(g, p.nodes[0]!);
    for (const n of p.nodes) g.appendChild(n);
    g.appendChild(w);
    p.group = g;
  } else {
    parent.insertBefore(w, after.nextSibling);
    relocateClipped(w);
    // A tight flex/grid row (fixed width signature line, toolbar) must not grow taller because
    // its short labels got inline translations; move the wrapper right after that row instead.
    if (flexBox && flexBaseline && flexBox.contains(w) && w.isConnected) {
      const fb = flexBox;
      const base = flexBaseline;
      const overflows = () =>
        fb.getBoundingClientRect().height > base.height + 2 ||
        (fb.scrollWidth > fb.clientWidth + 2 && fb.scrollWidth > base.scrollWidth + 2);
      if (overflows()) {
        let fixed = false;
        if (w.classList.contains('ilt-inline') && w.style.whiteSpace !== 'nowrap') {
          const prev = w.style.whiteSpace;
          w.style.whiteSpace = 'nowrap';
          if (!overflows() && !isClippedByAncestor(w)) fixed = true;
          else w.style.whiteSpace = prev;
        }
        if (!fixed) {
          const doc2 = winOf(fb).document;
          const body = doc2.body;
          const html = doc2.documentElement;
          let target: Element = fb;
          while (target.parentElement && target.parentElement !== body && target.parentElement !== html) {
            if (FLEX_DISPLAYS.has(winOf(target.parentElement).getComputedStyle(target.parentElement).display)) target = target.parentElement;
            else break;
          }
          const tp = target.parentElement;
          if (tp) tp.insertBefore(w, target.nextSibling);
        }
      }
    }
  }
  p.wrapper = w;
}

export function removeWrapper(p: Paragraph): void {
  removePending(p);
  p.wrapper?.remove();
  p.wrapper = undefined;
  if (p.group) {
    const g = p.group;
    p.group = undefined;
    if (g.parentNode) {
      g.replaceWith(...Array.from(g.childNodes).filter((n) => !isOurs(n)));
    }
  }
  if (p.unclamped) {
    for (const el of p.unclamped) {
      if (!el.querySelector(`.${WRAPPER_CLASS}`)) el.removeAttribute('data-ilt-unclamp');
    }
    p.unclamped = undefined;
  }
}