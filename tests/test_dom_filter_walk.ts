// DOM unit checks for filter helpers, block/inline detection and paragraph extraction.
import { createSuite } from './helpers.ts';
import { setupDom, resetBody, el } from './dom.ts';
import type { WalkContext } from '../src/core/types.ts';

const { window, document } = setupDom();
const filter = await import('../src/core/filter.ts');
const walk = await import('../src/core/walk.ts');

const { check, eq, deepEq, finish } = createSuite('dom-filter-walk');

function makeCtx(overrides: Partial<WalkContext> = {}): WalkContext {
  return {
    rule: { only: [], ignore: [], block: [], inline: [], keep: [], css: '' },
    onlySel: '',
    ignoreSel: '',
    blockSel: '',
    inlineSel: '',
    keepSel: '',
    styles: new WeakMap(),
    blockDesc: new WeakMap(),
    shell: new WeakMap(),
    ...overrides,
  };
}

// ---- filter helpers ----
{
  resetBody(
    document,
    `<div id="wrap" class="ilt-t"><div id="inside"></div></div>
     <div id="ui" data-ilt-ui></div>
     <div id="mark"></div>
     <div id="group" class="ilt-g"><span id="group-child"></span></div>
     <p id="normal">plain text</p>`,
  );
  const wrap = document.getElementById('wrap')!;
  const ui = document.getElementById('ui')!;
  const mark = document.getElementById('mark')!;
  const group = document.getElementById('group')!;
  const normal = document.getElementById('normal')!;
  const inside = document.getElementById('inside')!;
  const groupChild = document.getElementById('group-child')!;
  (mark as unknown as Record<string, unknown>)[filter.MARK] = true;
  const textNode = document.createTextNode('x');

  check('isOurs recognizes wrapper class', filter.isOurs(wrap));
  check('isOurs recognizes data-ilt-ui', filter.isOurs(ui));
  check('isOurs recognizes MARK expando', filter.isOurs(mark));
  check('isOurs ignores normal elements', !filter.isOurs(normal));
  check('isOurs ignores group elements', !filter.isOurs(group));
  check('isOurs ignores text nodes', !filter.isOurs(textNode));
  check('isGroup recognizes group elements', filter.isGroup(group));
  check('isGroup rejects wrapper, normal, text and null', !filter.isGroup(wrap) && !filter.isGroup(normal) && !filter.isGroup(textNode) && !filter.isGroup(null) && !filter.isGroup(undefined));
  check('isInsideOurs checks node itself and ancestors', filter.isInsideOurs(wrap) && filter.isInsideOurs(inside));
  check('isInsideOurs rejects group child outside a wrapper', !filter.isInsideOurs(groupChild));
  check('isInsideOurs rejects plain elements', !filter.isInsideOurs(normal));

  check('tagOf uppercases HTML tag names', filter.tagOf(normal) === 'P');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  check('tagOf uppercases foreign namespace tag names', filter.tagOf(svg) === 'SVG');

  const probe = el(document, 'div', '');
  probe.className = 'foo bar';
  probe.setAttribute('data-x', '1');
  check('safeMatches returns true for matching selectors', filter.safeMatches(probe, '.foo') && filter.safeMatches(probe, '[data-x="1"]'));
  check('safeMatches returns false for non-matching selectors', !filter.safeMatches(probe, '.missing'));
  let invalidThrew = false;
  let invalidResult = true;
  try {
    invalidResult = filter.safeMatches(probe, ':::not-a-selector');
  } catch {
    invalidThrew = true;
  }
  check('safeMatches swallows invalid selector errors', !invalidThrew && invalidResult === false);

  document.body.appendChild(probe);
  const parent = el(document, 'div');
  parent.appendChild(probe);
  check('parentOrHost returns the light-DOM parent', filter.parentOrHost(probe) === parent);
  const host = el(document, 'div');
  document.body.appendChild(host);
  const sr = host.attachShadow({ mode: 'open' });
  const shadowChild = el(document, 'span');
  sr.appendChild(shadowChild);
  check('parentOrHost returns the shadow host for a direct shadow child', filter.parentOrHost(shadowChild) === host);
  const detached = el(document, 'div');
  eq('parentOrHost returns null for a detached element', filter.parentOrHost(detached), null);

  const openHost = el(document, 'div');
  const openShadow = openHost.attachShadow({ mode: 'open' });
  check('getShadow returns an open shadow root', filter.getShadow(openHost) === openShadow);
  const closedHost = el(document, 'div');
  const fakeClosed = el(document, 'div');
  Object.defineProperty(closedHost, 'openOrClosedShadowRoot', { value: fakeClosed, configurable: true });
  check('getShadow uses the extension openOrClosedShadowRoot hook', filter.getShadow(closedHost) === (fakeClosed as unknown as ShadowRoot));
  const svgHost = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  check('getShadow returns null for foreign namespace elements without a root', filter.getShadow(svgHost) === null);

  const g = globalThis as unknown as { chrome?: unknown };
  const oldChrome = g.chrome;
  const chromedHost = el(document, 'div');
  const chromedRoot = el(document, 'div');
  g.chrome = { dom: { openOrClosedShadowRoot: (node: Element) => (node === chromedHost ? chromedRoot : null) } };
  check('getShadow falls back to chrome.dom.openOrClosedShadowRoot', filter.getShadow(chromedHost) === (chromedRoot as unknown as ShadowRoot));
  g.chrome = {
    dom: {
      openOrClosedShadowRoot: () => {
        throw new Error('denied');
      },
    },
  };
  check('getShadow swallows chrome.dom errors', filter.getShadow(el(document, 'div')) === null);
  if (oldChrome === undefined) delete g.chrome;
  else g.chrome = oldChrome;
}
{
  // style caching
  resetBody(document, '<div id="a"></div><div id="b"></div>');
  const ctx = makeCtx();
  const a = document.getElementById('a')!;
  const b = document.getElementById('b')!;
  const sa = filter.styleOf(a, ctx);
  const sa2 = filter.styleOf(a, ctx);
  check('styleOf caches computed styles per element', sa === sa2);
  check('styleOf computes different elements separately', sa !== filter.styleOf(b, ctx));
}
{
  // no-translate shield
  resetBody(document, '<div id="plain"></div><div id="tn" translate="no"></div><div id="nt" class="notranslate"></div>');
  const plain = document.getElementById('plain')!;
  const tn = document.getElementById('tn')!;
  const nt = document.getElementById('nt')!;
  check('hasNoTranslate detects translate=no', filter.hasNoTranslate(tn));
  check('hasNoTranslate detects .notranslate', filter.hasNoTranslate(nt));
  check('hasNoTranslate is false for normal elements', !filter.hasNoTranslate(plain));

  document.documentElement.setAttribute('translate', 'no');
  document.body.setAttribute('translate', 'no');
  check('hasNoTranslate shields root translate=no on html', !filter.hasNoTranslate(document.documentElement));
  check('hasNoTranslate shields root translate=no on body', !filter.hasNoTranslate(document.body));
  document.documentElement.removeAttribute('translate');
  document.body.removeAttribute('translate');
  document.documentElement.classList.add('notranslate');
  document.body.classList.add('notranslate');
  check('hasNoTranslate shields root .notranslate on html', !filter.hasNoTranslate(document.documentElement));
  check('hasNoTranslate shields root .notranslate on body', !filter.hasNoTranslate(document.body));
  document.documentElement.classList.remove('notranslate');
  document.body.classList.remove('notranslate');

  for (const id of ['app', 'root', '__next', '__nuxt', 'svelte']) {
    resetBody(document, `<div id="${id}" translate="no"></div>`);
    const rootLike = document.getElementById(id)!;
    check(`hasNoTranslate shields body-level #${id}`, !filter.hasNoTranslate(rootLike));
    const nested = el(document, 'div');
    nested.id = id;
    nested.setAttribute('translate', 'no');
    resetBody(document, '<div id="outer"></div>');
    document.getElementById('outer')!.appendChild(nested);
    check(`hasNoTranslate still applies to nested #${id}`, filter.hasNoTranslate(nested));
  }
  resetBody(document, '<div id="other" translate="no"></div>');
  check('hasNoTranslate applies to other body-level ids', filter.hasNoTranslate(document.getElementById('other')!));
}
{
  resetBody(
    document,
    `<p>Keep <span id="inl" translate="no">Brand</span> <span id="nt" class="notranslate">Name</span>
     <span id="hid" translate="no" style="display:none">Hidden</span> text</p>`,
  );
  const ctx = makeCtx();
  const inl = document.getElementById('inl')!;
  const nt = document.getElementById('nt')!;
  const hid = document.getElementById('hid')!;
  check('isInlineKeep accepts visible translate=no tokens', filter.isInlineKeep(inl, ctx));
  check('isInlineKeep accepts visible .notranslate tokens', filter.isInlineKeep(nt, ctx));
  check('isInlineKeep rejects hidden notranslate tokens', !filter.isInlineKeep(hid, ctx));
  check('shouldSkip covers notranslate', filter.shouldSkip(inl, ctx) && filter.shouldSkip(nt, ctx));
  check('shouldSkip rejects normal prose', !filter.shouldSkip(document.querySelector('p')!, ctx));
}
{
  resetBody(
    document,
    `<div id="normal">text</div>
     <code id="code">x</code>
     <kbd id="kbd">x</kbd>
     <img id="img" alt="x">
     <span id="katex" class="katex">x</span>
     <div id="mathjax" class="MathJax">x</div>
     <span id="mathrender" class="math-renderer">x</span>
     <span id="keep" class="keep">x</span>`,
  );
  const ctx = makeCtx({ keepSel: '.keep' });
  const ctxInvalid = makeCtx({ keepSel: '[' });
  const id = (n: string) => document.getElementById(n)!;
  check('isAtomic recognizes ATOMIC_TAGS', filter.isAtomic(id('code'), ctx) && filter.isAtomic(id('kbd'), ctx) && filter.isAtomic(id('img'), ctx));
  check('isAtomic recognizes universal math containers', filter.isAtomic(id('katex'), ctx) && filter.isAtomic(id('mathjax'), ctx));
  check('isAtomic honors ctx.keepSel', filter.isAtomic(id('keep'), ctx));
  check('isAtomic is false for normal text elements', !filter.isAtomic(id('normal'), ctx));
  check('isAtomic with an invalid keepSel selector does not throw', !filter.isAtomic(id('normal'), ctxInvalid));
}
{
  // hard skip checks
  resetBody(document, '<div id="normal">ok</div>');
  const ctx = makeCtx({ ignoreSel: '.custom-ignore' });
  const make = (tag: string, style = '') => {
    const node = el(document, tag, style);
    document.body.appendChild(node);
    return node;
  };
  for (const tag of ['script', 'style', 'noscript', 'template', 'head', 'title', 'meta', 'link', 'base', 'slot', 'iframe', 'pre', 'svg', 'rp', 'rt', 'datalist', 'param', 'track']) {
    check(`isHardSkipped skips <${tag}>`, filter.isHardSkipped(el(document, tag), ctx));
  }
  const wrap = make('div');
  wrap.className = 'ilt-t';
  check('isHardSkipped skips our wrapper', filter.isHardSkipped(wrap, ctx));
  const skipAttr = make('div');
  skipAttr.setAttribute('data-ilt-skip', '');
  check('isHardSkipped honors data-ilt-skip', filter.isHardSkipped(skipAttr, ctx));
  const ariaHidden = make('span', 'display:inline');
  ariaHidden.setAttribute('aria-hidden', 'true');
  check('isHardSkipped skips inline aria-hidden=true decorations', filter.isHardSkipped(ariaHidden, ctx));
  const ariaHiddenBlock = make('div', 'display:block');
  ariaHiddenBlock.setAttribute('aria-hidden', 'true');
  check('isHardSkipped allows block aria-hidden=true containers', !filter.isHardSkipped(ariaHiddenBlock, ctx));
  const ariaShown = make('div');
  ariaShown.setAttribute('aria-hidden', 'false');
  check('isHardSkipped allows aria-hidden=false', !filter.isHardSkipped(ariaShown, ctx));
  const hiddenEl = make('div');
  hiddenEl.hidden = true;
  check('isHardSkipped skips hidden elements', filter.isHardSkipped(hiddenEl, ctx));
  const editable = make('div');
  editable.setAttribute('contenteditable', 'true');
  check('isHardSkipped skips contenteditable elements', filter.isHardSkipped(editable, ctx));
  for (const [name, apply] of [
    ['material icon', (n: HTMLElement) => (n.className = 'material-icons')],
    ['codicon', (n: HTMLElement) => (n.className = 'codicon')],
    ['monaco editor', (n: HTMLElement) => (n.className = 'monaco-editor')],
    ['code role', (n: HTMLElement) => n.setAttribute('role', 'code')],
    ['sr-only', (n: HTMLElement) => (n.className = 'sr-only')],
  ] as [string, (n: HTMLElement) => void][]) {
    const node = make('div');
    apply(node);
    check(`isHardSkipped skips ${name}`, filter.isHardSkipped(node, ctx));
  }
  const fa = make('i');
  fa.className = 'fa fa-star';
  check('isHardSkipped skips ligature/icon font elements', filter.isHardSkipped(fa, ctx));
  const custom = make('div');
  custom.className = 'custom-ignore';
  check('isHardSkipped honors ctx.ignoreSel', filter.isHardSkipped(custom, ctx));
  check('isHardSkipped rejects a visible normal element', !filter.isHardSkipped(make('div'), ctx));

  const shadowHost = make('div');
  shadowHost.attachShadow({ mode: 'open' });
  check('isHardSkipped skips shadow hosts without a slot', filter.isHardSkipped(shadowHost, ctx));
  const slottedHost = make('div');
  const slottedShadow = slottedHost.attachShadow({ mode: 'open' });
  slottedShadow.innerHTML = '<slot></slot>';
  check('isHardSkipped allows shadow hosts that project a slot', !filter.isHardSkipped(slottedHost, ctx));

  let hiddenCalls = 0;
  let hiddenArg: Element | null = null;
  const hiddenCtx = makeCtx({ onHidden: (node) => { hiddenCalls++; hiddenArg = node; } });
  const displayNone = make('span', 'display:none');
  check('isHardSkipped skips display:none', filter.isHardSkipped(displayNone, hiddenCtx));
  check('display:none notifies onHidden', hiddenCalls === 1 && hiddenArg === displayNone);
  const visibilityHidden = make('span', 'visibility:hidden');
  check('isHardSkipped skips visibility:hidden without onHidden', filter.isHardSkipped(visibilityHidden, hiddenCtx) && hiddenCalls === 1);

  check('isHardSkipped skips clip rect(0,0,0,0)', filter.isHardSkipped(make('div', 'clip:rect(0px, 0px, 0px, 0px)'), makeCtx()));
  check('isHardSkipped skips clip-path inset(50%)', filter.isHardSkipped(make('div', 'clip-path:inset(50%)'), makeCtx()));
  check('isHardSkipped skips clip-path inset(100%)', filter.isHardSkipped(make('div', 'clip-path:inset(100%)'), makeCtx()));
  check('isHardSkipped allows clip-path inset(10%)', !filter.isHardSkipped(make('div', 'clip-path:inset(10%)'), makeCtx()));
  check('isHardSkipped skips zero-size absolute overflow-hidden boxes', filter.isHardSkipped(make('div', 'overflow:hidden;position:absolute;width:1px;height:1px'), makeCtx()));
  check('isHardSkipped skips tiny fixed clip boxes', filter.isHardSkipped(make('div', 'overflow:clip;position:fixed;width:0px;height:20px'), makeCtx()));
  check('isHardSkipped allows normal-size clipped boxes', !filter.isHardSkipped(make('div', 'overflow:hidden;position:absolute;width:100px;height:20px'), makeCtx()));
  check('isHardSkipped allows hidden overflow on static boxes', !filter.isHardSkipped(make('div', 'overflow:hidden;position:static;width:0px;height:0px'), makeCtx()));

  const slottedChild = make('span');
  const hiddenSlot = make('slot', 'display:none');
  slottedChild.textContent = 'slotted';
  Object.defineProperty(slottedChild, 'assignedSlot', { value: hiddenSlot, configurable: true });
  let slotHiddenCalls = 0;
  const slotCtx = makeCtx({ onHidden: () => slotHiddenCalls++ });
  check('isHardSkipped skips elements assigned to a hidden slot', filter.isHardSkipped(slottedChild, slotCtx));
  check('hidden slot notifies onHidden', slotHiddenCalls === 1);
}
{
  // isBlockedByAncestor and isBlock
  resetBody(document, '<div id="outer"><div id="mid"><span id="leaf">text</span></div></div>');
  const ctx = makeCtx();
  const leaf = document.getElementById('leaf')!;
  const mid = document.getElementById('mid')!;
  check('isBlockedByAncestor is false for ordinary ancestry', !filter.isBlockedByAncestor(leaf, ctx));
  const wrap = el(document, 'div');
  wrap.className = 'ilt-t';
  wrap.appendChild(leaf);
  document.body.appendChild(wrap);
  check('isBlockedByAncestor detects an ours ancestor', filter.isBlockedByAncestor(leaf, ctx));

  resetBody(document, '<p>Parent <code id="atomic-parent"><span id="in-code">x</span></code></p>');
  check('isBlockedByAncestor detects an atomic ancestor', filter.isBlockedByAncestor(document.getElementById('in-code')!, ctx));

  resetBody(document, '<div translate="no"><span id="skip-child">x</span></div>');
  check('isBlockedByAncestor detects a no-translate ancestor', filter.isBlockedByAncestor(document.getElementById('skip-child')!, ctx));

  resetBody(document, '<div id="host"></div>');
  const host = document.getElementById('host')!;
  const sr = host.attachShadow({ mode: 'open' });
  sr.innerHTML = '<slot></slot>';
  const shadowLeaf = el(document, 'span');
  sr.appendChild(shadowLeaf);
  check('isBlockedByAncestor crosses an unblocked shadow host', !filter.isBlockedByAncestor(shadowLeaf, ctx));
  host.className = 'ilt-t';
  check('isBlockedByAncestor crosses to a blocked shadow host', filter.isBlockedByAncestor(shadowLeaf, ctx));

  resetBody(
    document,
    `<div id="blk" class="force-block">x</div>
     <span id="inl" class="force-inline">x</span>
     <span id="fb" class="force-block">x</span>
     <div id="fi" class="force-inline">x</div>
     <span id="both" class="force-block force-inline">x</span>
     <span id="flex" style="display:flex">x</span>
     <span id="contents" style="display:contents">x</span>
     <span id="ib" style="display:inline-block">x</span>`,
  );
  const blockCtx = makeCtx({ blockSel: '.force-block', inlineSel: '.force-inline' });
  check('isBlock uses computed display for blocks', walk.isBlock(document.getElementById('blk')!, makeCtx()));
  check('isBlock uses computed display for inline spans', !walk.isBlock(document.getElementById('inl')!, makeCtx()));
  check('isBlock treats inline-block/flex as block boundaries', walk.isBlock(document.getElementById('flex')!, makeCtx()) && walk.isBlock(document.getElementById('ib')!, makeCtx()));
  check('isBlock treats display:contents as inline', !walk.isBlock(document.getElementById('contents')!, makeCtx()));
  check('isBlock lets blockSel force inline spans to block', walk.isBlock(document.getElementById('fb')!, blockCtx));
  check('isBlock lets inlineSel force divs inline', !walk.isBlock(document.getElementById('fi')!, blockCtx));
  check('isBlock gives blockSel precedence when both match', walk.isBlock(document.getElementById('both')!, blockCtx));
  check(
    'INLINE_LEVEL_DISPLAYS contains inline-level containers',
    ['inline', 'contents', 'inline-block', 'inline-flex', 'inline-grid', 'inline-table'].every((d) => walk.INLINE_LEVEL_DISPLAYS.has(d)),
  );
}

// ---- walk helpers ----
eq('hashText computes the djb2 hash for empty string', walk.hashText(''), '45h');
eq('hashText computes the djb2 hash for a single char', walk.hashText('a'), '3t3a');
eq('hashText computes a stable hash for ASCII text', walk.hashText('hello'), '4bj995');
eq('hashText computes a stable hash for prose', walk.hashText('Hello world'), '127r82p');
eq('hashText computes a stable hash for Chinese text', walk.hashText('这是一个中文段落。'), '9291pb');
check('hashText distinguishes different texts', walk.hashText('hello') !== walk.hashText('Hello'));
eq('hashText is deterministic', walk.hashText('repeat me'), walk.hashText('repeat me'));

{
  const textNode = (v: string) => document.createTextNode(v);
  resetBody(document, '<div id="a"><span id="b"><em id="c">deep</em></span></div><span id="plain">direct text</span>');
  const a = document.getElementById('a')!;
  const b = document.getElementById('b')!;
  const c = document.getElementById('c')!;
  const plain = document.getElementById('plain')!;
  eq('textCarrier ignores surrounding whitespace text', walk.textCarrier([textNode('  '), plain, textNode('\n')]), plain);
  eq('textCarrier descends through single-child shells', walk.textCarrier([a]), c);
  eq('textCarrier returns null for multiple sibling elements', walk.textCarrier([b, plain]), null);
  eq('textCarrier returns null for non-whitespace text siblings', walk.textCarrier([textNode(' prose'), b]), null);
  eq('textCarrier returns null for mixed nodes when text is non-whitespace', walk.textCarrier([b, textNode('tail')]), null);
  const multi = el(document, 'div');
  multi.innerHTML = '<span>one</span><span>two</span>';
  eq('textCarrier returns the parent when multiple children remain', walk.textCarrier([multi]), multi);
  eq('textCarrier finds the text-carrying descendant', walk.textCarrier([b]), c);
}

{
  // paragraph extraction cases
  const extract = (html: string, overrides: Partial<WalkContext> = {}) => {
    resetBody(document, html);
    const ctx = makeCtx(overrides);
    return { ps: walk.extractParagraphs(document.body, ctx), ctx };
  };

  {
    const { ps } = extract('<p>Hello <b>world</b>!</p>');
    eq('extractParagraphs extracts one inline run as one paragraph', ps.length, 1);
    const p = ps[0]!;
    eq('paragraph root is the block element', p.root.tagName, 'P');
    eq('paragraph text joins inline descendants', p.text, 'Hello world!');
    eq('paragraph rich text marks wrapped inline tags', p.rich, 'Hello <t0>world</t0>!');
    eq('paragraph hash matches text hash', p.hash, walk.hashText('Hello world!'));
    eq('paragraph tokens hold wrap metadata', p.tokens.length, 1);
    eq('wrap token tag is lower-case', p.tokens[0]?.tag, 'b');
    eq('paragraph anchor is the last run node', p.anchor, p.nodes[p.nodes.length - 1]);
    eq('paragraph nodes are preserved in order', p.nodes.length, 3);
    eq('normal paragraph has no pre whitespace mode', p.preWhitespace, undefined);
  }
  {
    const { ps } = extract('<div><p>First</p><p>Second</p></div>');
    deepEq('extractParagraphs returns block paragraphs in document order', ps.map((p) => p.text), ['First', 'Second']);
  }
  {
    const { ps } = extract('<div>Before <span>middle</span><p>After</p></div>');
    deepEq('extractParagraphs splits runs at block boundaries', ps.map((p) => p.text), ['Before middle', 'After']);
  }
  {
    const { ps } = extract('<p>Alpha<br>Beta</p>');
    deepEq('extractParagraphs treats <br> as a paragraph boundary', ps.map((p) => p.text), ['Alpha', 'Beta']);
    check('extractParagraphs does not include <br> in paragraph nodes', ps.every((p) => p.nodes.every((n) => n.nodeName !== 'BR')));
  }
  {
    const { ps } = extract('<div id="host"><div style="display:contents">Inner <b>text</b></div></div>');
    eq('extractParagraphs traverses display:contents wrappers', ps.length, 1);
    eq('display:contents run belongs to the outer block', ps[0]?.root.id, 'host');
    eq('display:contents run keeps inline formatting', ps[0]?.rich, 'Inner <t0>text</t0>');
  }
  {
    const { ps } = extract('<div aria-hidden="true"><p>Visible chart prose</p></div>');
    deepEq('extractParagraphs translates prose inside block aria-hidden containers', ps.map((p) => p.text), ['Visible chart prose']);
  }
  {
    const { ps } = extract('<p>Read docs <span aria-hidden="true" style="display:inline">↗</span> now</p>');
    eq('inline aria-hidden decoration stays out of prose', ps[0]?.text, 'Read docs now');
  }
  {
    const { ps } = extract('<div>Hello <span style="display:none">hidden</span><script>bad()</script> world</div>');
    eq('extractParagraphs skips hidden and script content', ps.length, 1);
    eq('skipped content does not leak into text', ps[0]?.text, 'Hello world');
    check('skipped content does not leak into rich text', !ps[0]?.rich.includes('hidden') && !ps[0]?.rich.includes('bad'));
  }
  {
    const { ps } = extract('<div>Before<pre>code</pre>After</div>');
    deepEq('skipped block-level regions break surrounding paragraphs', ps.map((p) => p.text), ['Before', 'After']);
  }
  {
    const { ps } = extract('<p>Use <code>foo()</code> now</p>');
    eq('atomic tags stay in the paragraph as tokens', ps.length, 1);
    eq('atomic paragraph rich text uses numbered marker', ps[0]?.rich, 'Use {{0}} now');
    eq('atomic paragraph visible text omits token content', ps[0]?.text, 'Use now');
    eq('atomic token stores kind and element', ps[0]?.tokens[0]?.kind, 'atomic');
    eq('atomic token references the original element', ps[0]?.tokens[0]?.el?.tagName, 'CODE');
  }
  {
    const { ps } = extract('<p>Hello <span translate="no">Brand</span> world</p>');
    eq('visible notranslate inline tokens become atomic placeholders', ps[0]?.rich, 'Hello {{0}} world');
    eq('notranslate token is atomic', ps[0]?.tokens[0]?.kind, 'atomic');
    eq('notranslate token keeps its original element', ps[0]?.tokens[0]?.el?.textContent, 'Brand');
  }
  {
    const { ps } = extract('<div class="article"><p>Inside text</p></div><div><p>Outside text</p></div>', { onlySel: '.article' });
    deepEq('onlySel restricts extraction to matching regions', ps.map((p) => p.text), ['Inside text']);
  }
  {
    const { ps } = extract('<p>Keep <span class="ignore">Drop</span> text</p>', { ignoreSel: '.ignore' });
    eq('ignoreSel removes skipped inline content without breaking prose', ps[0]?.text, 'Keep text');
  }
  {
    const { ps } = extract('<p>Ref <span class="keep">SKU-42</span> end</p>', { keepSel: '.keep' });
    eq('keepSel turns matching elements into atomic placeholders', ps[0]?.rich, 'Ref {{0}} end');
    eq('keepSel token references matching element', ps[0]?.tokens[0]?.el?.className, 'keep');
  }
  {
    const { ps } = extract('<div><p>12345</p><p>https://example.com/x</p><p>Valid prose here.</p></div>');
    deepEq('extractParagraphs filters out machine tokens and non-prose', ps.map((p) => p.text), ['Valid prose here.']);
  }
  {
    const { ps } = extract('<div style="white-space: pre-wrap">Line one\n  Line two</div>');
    eq('pre-wrap root preserves newlines in paragraph text', ps[0]?.text, 'Line one\n  Line two');
    eq('pre-wrap root records preWhitespace', ps[0]?.preWhitespace, 'pre-wrap');
    check('pre-wrap rich text preserves newline', ps[0]?.rich.includes('\n') === true);
  }
  {
    const { ps } = extract('<div style="white-space: normal"><span style="white-space: pre-wrap">Line one\n line two</span></div>');
    eq('text carrier whitespace is detected when root collapses', ps[0]?.preWhitespace, 'pre-wrap');
    eq('carrier pre whitespace preserves its newlines', ps[0]?.text, 'Line one\n line two');
  }
  {
    const { ps } = extract('<header>Header text</header>Leaked direct text');
    deepEq('page shell direct text is skipped while header prose is extracted', ps.map((p) => p.text), ['Header text']);
  }
  {
    const { ps } = extract('<div><main>Main text</main>leak inside shell</div>');
    deepEq('body-level shell wrappers skip their leaked direct text', ps.map((p) => p.text), ['Main text']);
  }
  {
    const { ps } = extract('<div><span style="display:inline-block">T</span>he quick brown fox</div>');
    eq('inline-block single-letter drop caps stay attached to the word', ps[0]?.text, 'The quick brown fox');
    eq('drop-cap span is wrapped as an inline tag', ps[0]?.tokens[0]?.tag, 'span');
  }
  {
    const { ps } = extract('<p>Read <a style="display:inline-block">more</a> now</p>');
    eq('phrasing inline-block links stay inside prose', ps[0]?.text, 'Read more now');
    eq('phrasing inline-block link becomes wrap token', ps[0]?.tokens[0]?.tag, 'a');
  }
  {
    const { ps } = extract('<div><a style="display:inline-block">Open</a></div>');
    eq('standalone inline-block links become their own paragraph', ps.length, 1);
    eq('standalone inline-block paragraph root is the link element', ps[0]?.root.tagName, 'A');
  }
  {
    resetBody(document, '<div id="host"></div>');
    const host = document.getElementById('host')!;
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = 'Direct shadow prose';
    const ps = walk.extractParagraphs(sr, makeCtx());
    eq('direct shadow root text is extracted', ps.length, 1);
    eq('direct shadow root paragraph root normalizes to its host', ps[0]?.root, host);
    check('direct shadow root paragraph anchor is a text node', ps[0]?.anchor.nodeType === Node.TEXT_NODE);
  }
  {
    resetBody(document, '<div id="host"></div>');
    const host = document.getElementById('host')!;
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = '<p>Shadow block prose</p>';
    const ps = walk.extractParagraphs(sr, makeCtx());
    eq('shadow block paragraphs are extracted', ps.map((p) => p.text).join('|'), 'Shadow block prose');
  }
  {
    resetBody(document, '<div class="force-block">Block ancestor text</div>');
    const ps = walk.extractParagraphs(document.body, makeCtx({ blockSel: '.force-block' }));
    deepEq('blockSel forces matching inline tags to act as block roots', ps.map((p) => p.text), ['Block ancestor text']);
  }
  {
    resetBody(document, '<p>Root skip target</p>');
    const p = document.querySelector('p')!;
    p.setAttribute('translate', 'no');
    const ps = walk.extractParagraphs(p, makeCtx());
    deepEq('extractParagraphs skips a root element that should be skipped', ps.map((x) => x.text), []);
  }
}

finish();
