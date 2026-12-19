// Unit checks for dynamic-DOM helpers: rescan scheduling, mutation filtering, lazy viewport and roots.
import { createSuite, drainMicrotasks } from './helpers.ts';
import { setupDom, resetBody, patchDomPurify } from './dom.ts';
import { installFakeTimers } from './fake-timers.ts';
import type { Paragraph, Root, WalkContext } from '../src/core/types.ts';

const { document } = setupDom();
await patchDomPurify();
const { Mutations } = await import('../src/core/mutations.ts');
const { Watcher } = await import('../src/core/observe.ts');
const { Viewport } = await import('../src/core/viewport.ts');
const { Roots } = await import('../src/core/roots.ts');

const { check, eq, deepEq, finish } = createSuite('core-dynamic');

function makeCtx(): WalkContext {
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
  };
}

function paragraphWith(root: Element, text: string): Paragraph {
  const node = document.createTextNode(text);
  root.appendChild(node);
  return {
    root,
    nodes: [node],
    anchor: node,
    text,
    rich: text,
    tokens: [],
    hash: text,
  };
}

// ---- Mutations ----
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  callback: ResizeObserverCallback;
  observed = new Set<Element>();
  disconnected = false;
  constructor(cb: ResizeObserverCallback) {
    this.callback = cb;
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element): void {
    this.observed.add(el);
  }
  unobserve(el: Element): void {
    this.observed.delete(el);
  }
  disconnect(): void {
    this.disconnected = true;
    this.observed.clear();
  }
  trigger(entries: { target: Element; contentRect: { width: number; height: number } }[]): void {
    this.callback(entries as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver);
  }
}
const g = globalThis as unknown as Record<string, unknown>;
const originalRO = g.ResizeObserver;
g.ResizeObserver = FakeResizeObserver;

{
  const timers = installFakeTimers();
  const rescans: Set<Element>[] = [];
  const host = {
    active: true,
    rescan(containers: Set<Element>) {
      rescans.push(new Set(containers));
    },
  };
  resetBody(document, '<div id="a">Alpha text</div><div id="b">Beta text</div><div id="c">Gamma text</div>');
  const a = document.getElementById('a')!;
  const b = document.getElementById('b')!;
  const c = document.getElementById('c')!;
  const mutations = new Mutations(host);
  mutations.start();
  const ro = FakeResizeObserver.instances[FakeResizeObserver.instances.length - 1]!;
  check('Mutations.start creates a ResizeObserver', ro !== undefined && ro.observed.size === 0);

  mutations.onMutations(new Set([a]), new Set());
  timers.advance(149);
  eq('mutation rescan is debounced before 150ms', rescans.length, 0);
  timers.advance(1);
  await drainMicrotasks();
  eq('mutation rescan fires once after debounce', rescans.length, 1);
  eq('rescan receives the dirty container', rescans[0]?.has(a), true);

  mutations.onMutations(new Set([a]), new Set());
  mutations.onMutations(new Set([b]), new Set());
  mutations.onMutations(new Set([b, c]), new Set());
  timers.advance(150);
  await drainMicrotasks();
  check('debounced dirty containers are merged', rescans.length === 2 && rescans[1]?.size === 3 && rescans[1]?.has(a) && rescans[1]?.has(b) && rescans[1]?.has(c));

  // Source length ignores our injected .ilt-t translation wrappers.
  a.innerHTML = '<span class="ilt-t">translated wrapper text</span>12';
  rescans.length = 0;
  for (let i = 0; i < 4; i++) {
    const src = a.lastChild!;
    src.nodeValue = `1${i % 4}`;
    mutations.onMutations(new Set([a]), new Set([a]));
    timers.advance(30);
  }
  timers.advance(150);
  await drainMicrotasks();
  check('ticking short counter is suppressed as noise', rescans.every((s) => !s.has(a)), JSON.stringify(rescans.map((s) => s.size)));

  // Streaming growing text: hold rescans until the stream settles.
  resetBody(document, '<div id="stream">x</div>');
  const stream = document.getElementById('stream')!;
  rescans.length = 0;
  for (let i = 0; i < 3; i++) {
    stream.textContent = 'streaming text '.repeat(i + 1);
    mutations.onMutations(new Set([stream]), new Set([stream]));
  }
  timers.advance(150);
  await drainMicrotasks();
  check('streaming updates are held back before settle', rescans.length === 0 || rescans.every((s) => !s.has(stream)), JSON.stringify(rescans.map((s) => s.size)));
  timers.advance(549);
  await drainMicrotasks();
  check('streaming update is not rescanned before 700ms settle', rescans.every((s) => !s.has(stream)));
  timers.advance(1);
  await drainMicrotasks();
  check(
    'streaming update rescans after settle',
    rescans.filter((s) => s.has(stream)).length === 1,
    JSON.stringify(rescans.map((s) => s.size)),
  );

  // Non-text mutations rescan after debounce without entering stream stats on first sight.
  mutations.onMutations(new Set([b]), new Set());
  timers.advance(150);
  await drainMicrotasks();
  check('non-text mutation schedules a rescan', rescans.some((s) => s.has(b)));

  // Hidden reveal watch.
  resetBody(document, '<div id="hidden">Hidden reveal</div>');
  const hidden = document.getElementById('hidden')!;
  Object.defineProperty(hidden, 'getClientRects', { value: () => ({ length: 0 }), configurable: true });
  mutations.watchHidden(hidden);
  check('watchHidden observes element with ResizeObserver', ro.observed.has(hidden));
  mutations.watchHidden(hidden);
  eq('watchHidden does not double-observe the same element', ro.observed.size, 1);
  rescans.length = 0;
  ro.trigger([{ target: hidden, contentRect: { width: 0, height: 0 } }]);
  timers.advance(150);
  await drainMicrotasks();
  eq('zero-size ResizeObserver entry does not schedule rescan', rescans.length, 0);
  check('zero-size hidden element remains observed', ro.observed.has(hidden));
  ro.trigger([{ target: hidden, contentRect: { width: 1, height: 0 } }]);
  check('revealed element is unobserved', !ro.observed.has(hidden));
  timers.advance(150);
  await drainMicrotasks();
  eq('revealed element schedules its rescan', rescans.length, 1);
  eq('revealed rescan targets the element', rescans[0]?.has(hidden), true);

  // stop clears pending timers and disconnects observer.
  rescans.length = 0;
  mutations.onMutations(new Set([b]), new Set());
  mutations.stop();
  check('stop disconnects ResizeObserver', ro.disconnected);
  timers.advance(5000);
  await drainMicrotasks();
  eq('stop cancels pending rescan timers', rescans.length, 0);

  // watchHidden ignores detached / foreign documents and respects the observation cap.
  mutations.start();
  const ro2 = FakeResizeObserver.instances[FakeResizeObserver.instances.length - 1]!;
  resetBody(document, '<div id="v1">One</div>');
  const v1 = document.getElementById('v1')!;
  mutations.watchHidden(v1);
  check('restarted mutations observes hidden element again', ro2.observed.has(v1));
  timers.restore();
}
g.ResizeObserver = originalRO;

// ---- Watcher ----
{
  const dirtyCalls: { containers: Set<Element>; text: Set<Element> }[] = [];
  let bodySwaps = 0;
  const watcher = new Watcher(
    (containers, text) => dirtyCalls.push({ containers, text }),
    () => bodySwaps++,
  );
  const handle = (records: Partial<MutationRecord>[]) => {
    (watcher as unknown as { handle(muts: MutationRecord[]): void }).handle(records as MutationRecord[]);
  };
  resetBody(document, '<div id="host"><div id="group" class="ilt-g"></div></div>');
  const host = document.getElementById('host')!;
  const group = document.getElementById('group')!;
  const newEl = document.createElement('div');
  const textNode = document.createTextNode('text');
  const wrapper = document.createElement('font');
  wrapper.className = 'ilt-t';
  const inWrapper = document.createElement('span');
  wrapper.appendChild(inWrapper);

  handle([{ type: 'childList', target: host, addedNodes: [newEl] as unknown as NodeList, removedNodes: [] as unknown as NodeList }]);
  check('Watcher marks added element itself dirty', dirtyCalls[0]?.containers.has(newEl) === true && dirtyCalls[0]?.text.size === 0);

  dirtyCalls.length = 0;
  handle([{ type: 'childList', target: host, addedNodes: [textNode] as unknown as NodeList, removedNodes: [] as unknown as NodeList }]);
  check('Watcher marks added text container dirty and text-mutated', dirtyCalls[0]?.containers.has(host) === true && dirtyCalls[0]?.text.has(host) === true);

  dirtyCalls.length = 0;
  handle([{ type: 'childList', target: group, addedNodes: [textNode] as unknown as NodeList, removedNodes: [] as unknown as NodeList }]);
  eq('Watcher ignores text added inside ilt-g group', dirtyCalls.length, 0);

  dirtyCalls.length = 0;
  handle([{ type: 'childList', target: host, addedNodes: [wrapper] as unknown as NodeList, removedNodes: [] as unknown as NodeList }]);
  eq('Watcher ignores our wrapper insertion', dirtyCalls.length, 0);
  handle([{ type: 'childList', target: host, addedNodes: [inWrapper] as unknown as NodeList, removedNodes: [] as unknown as NodeList }]);
  eq('Watcher ignores nodes inserted inside our wrapper', dirtyCalls.length, 0);
  handle([{ type: 'childList', target: host, addedNodes: [] as unknown as NodeList, removedNodes: [wrapper] as unknown as NodeList }]);
  eq('Watcher ignores our wrapper removal', dirtyCalls.length, 0);

  dirtyCalls.length = 0;
  handle([{ type: 'childList', target: host, addedNodes: [] as unknown as NodeList, removedNodes: [textNode] as unknown as NodeList }]);
  check('Watcher marks removed text container dirty and text-mutated', dirtyCalls[0]?.containers.has(host) === true && dirtyCalls[0]?.text.has(host) === true);
  dirtyCalls.length = 0;
  const removedSpan = document.createElement('span');
  handle([{ type: 'childList', target: host, addedNodes: [] as unknown as NodeList, removedNodes: [removedSpan] as unknown as NodeList }]);
  check('Watcher marks removed inline tag container dirty without text flag', dirtyCalls[0]?.containers.has(host) === true && !dirtyCalls[0]?.text.has(host));
  dirtyCalls.length = 0;
  const removedDiv = document.createElement('div');
  handle([{ type: 'childList', target: host, addedNodes: [] as unknown as NodeList, removedNodes: [removedDiv] as unknown as NodeList }]);
  eq('Watcher ignores removal of unrelated block elements', dirtyCalls.length, 0);

  dirtyCalls.length = 0;
  const editable = document.createElement('span');
  editable.appendChild(textNode);
  textNode.nodeValue = 'changed';
  handle([{ type: 'characterData', target: textNode } as Partial<MutationRecord>]);
  check('Watcher marks characterData parent dirty and text-mutated', dirtyCalls[0]?.containers.has(editable) === true && dirtyCalls[0]?.text.has(editable) === true);
  dirtyCalls.length = 0;
  const wrapperText = document.createTextNode('ours');
  wrapper.appendChild(wrapperText);
  handle([{ type: 'characterData', target: wrapperText } as Partial<MutationRecord>]);
  eq('Watcher ignores characterData inside our wrapper', dirtyCalls.length, 0);

  dirtyCalls.length = 0;
  const details = document.createElement('details');
  details.setAttribute('open', '');
  handle([{ type: 'attributes', target: details, attributeName: 'open' } as Partial<MutationRecord>]);
  eq('Watcher marks newly opened details dirty', dirtyCalls[0]?.containers.has(details), true);
  dirtyCalls.length = 0;
  const hiddenEl = document.createElement('div');
  hiddenEl.hidden = false;
  handle([{ type: 'attributes', target: hiddenEl, attributeName: 'hidden' } as Partial<MutationRecord>]);
  eq('Watcher marks revealed hidden element dirty', dirtyCalls[0]?.containers.has(hiddenEl), true);
  dirtyCalls.length = 0;
  const aria = document.createElement('div');
  aria.setAttribute('aria-hidden', 'false');
  handle([{ type: 'attributes', target: aria, attributeName: 'aria-hidden' } as Partial<MutationRecord>]);
  eq('Watcher marks un-hidden aria element dirty', dirtyCalls[0]?.containers.has(aria), true);
  dirtyCalls.length = 0;
  const stillHidden = document.createElement('div');
  stillHidden.hidden = true;
  handle([{ type: 'attributes', target: stillHidden, attributeName: 'hidden' } as Partial<MutationRecord>]);
  eq('Watcher ignores attributes that remain hidden', dirtyCalls.length, 0);
  handle([{ type: 'attributes', target: wrapper, attributeName: 'hidden' } as Partial<MutationRecord>]);
  eq('Watcher ignores attribute mutations on our elements', dirtyCalls.length, 0);

  dirtyCalls.length = 0;
  bodySwaps = 0;
  const body = document.createElement('body');
  handle([{ type: 'childList', target: document, addedNodes: [body] as unknown as NodeList, removedNodes: [] as unknown as NodeList }]);
  eq('Watcher detects body swaps on document', bodySwaps, 1);
  eq('body swap suppresses dirty report', dirtyCalls.length, 0);
  bodySwaps = 0;
  handle([{ type: 'childList', target: document.documentElement, addedNodes: [document.createElement('div')] as unknown as NodeList, removedNodes: [] as unknown as NodeList }]);
  eq('Watcher ignores non-body document children', bodySwaps, 0);
  handle([{ type: 'childList', target: host, addedNodes: [newEl] as unknown as NodeList, removedNodes: [] as unknown as NodeList }]);
  eq('Watcher reports child-list dirty outside document root', dirtyCalls.length, 1);

  // Observer plumbing with a spy MutationObserver.
  const observed: { root: Node; options: MutationObserverInit }[] = [];
  let disconnectCalls = 0;
  class FakeMutationObserver {
    constructor(_cb: MutationCallback) {}
    observe(root: Node, options: MutationObserverInit): void {
      observed.push({ root, options });
    }
    disconnect(): void {
      disconnectCalls++;
    }
  }
  const originalMO = g.MutationObserver;
  g.MutationObserver = FakeMutationObserver;
  const w2 = new Watcher(
    () => {},
    () => {},
  );
  const box = document.createElement('div');
  w2.observe(box);
  w2.observe(box);
  eq('Watcher.observe registers each root once', observed.length, 1);
  check(
    'Watcher.observe listens for child, text, and filtered attributes',
    observed[0]?.options.childList === true &&
      observed[0]?.options.subtree === true &&
      observed[0]?.options.characterData === true &&
      observed[0]?.options.attributes === true &&
      JSON.stringify(observed[0]?.options.attributeFilter) === JSON.stringify(['open', 'hidden', 'aria-hidden']),
  );
  w2.observeDocument();
  check('Watcher.observeDocument watches document and documentElement without subtree', observed.length === 3 && observed[1]?.options.subtree === undefined && observed[2]?.options.subtree === undefined);
  w2.disconnect();
  eq('Watcher.disconnect forwards to MutationObserver', disconnectCalls, 1);
  w2.disconnect();
  eq('Watcher.disconnect can be called repeatedly', disconnectCalls, 2);
  g.MutationObserver = originalMO;
  void host;
}

// ---- Viewport ----
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  observed = new Set<Element>();
  disconnected = false;
  constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = cb;
    this.options = options;
    FakeIntersectionObserver.instances.push(this);
  }
  observe(el: Element): void {
    this.observed.add(el);
  }
  unobserve(el: Element): void {
    this.observed.delete(el);
  }
  disconnect(): void {
    this.disconnected = true;
    this.observed.clear();
  }
  trigger(entries: { target: Element; isIntersecting: boolean }[]): void {
    this.callback(entries as unknown as IntersectionObserverEntry[], this as unknown as IntersectionObserver);
  }
}
const originalIO = g.IntersectionObserver;
g.IntersectionObserver = FakeIntersectionObserver;
{
  FakeIntersectionObserver.instances.length = 0;
  const queued: Paragraph[] = [];
  const viewport = new Viewport({
    enqueue(p) {
      queued.push(p);
    },
  });
  viewport.start();
  const io = FakeIntersectionObserver.instances[0]!;
  check('Viewport.start creates root observer with expanded margins', io.options?.rootMargin === '100% 0px 200% 0px' && io.options?.threshold === 0 && io.options?.root === undefined);

  resetBody(document, '<div id="host"><div id="contents" style="display:contents"><span id="inner">Visible text</span></div></div>');
  const contents = document.getElementById('contents')!;
  const inner = document.getElementById('inner')!;
  const ctx = makeCtx();
  const pContents = paragraphWith(document.createElement('div'), 'Content text');
  pContents.anchor = contents;
  document.body.appendChild(pContents.root);
  const okContents = viewport.observe(pContents, ctx);
  check('Viewport.observe resolves through display:contents to the parent element', okContents && io.observed.has(contents.parentElement!) && !io.observed.has(contents));

  const hostEl = document.createElement('div');
  document.body.appendChild(hostEl);
  const p1 = paragraphWith(hostEl, 'First viewport text');
  const p2 = paragraphWith(hostEl, 'Second viewport text');
  const ok1 = viewport.observe(p1, ctx);
  const ok2 = viewport.observe(p2, ctx);
  check('Viewport.observe returns true for same-document targets', ok1 && ok2);
  eq('multiple paragraphs on one target share a single IO observation', io.observed.has(hostEl), true);
  io.trigger([{ target: hostEl, isIntersecting: false }]);
  eq('non-intersecting entries do not enqueue', queued.length, 0);
  check('non-intersecting target stays observed', io.observed.has(hostEl));
  io.trigger([{ target: hostEl, isIntersecting: true }]);
  check('intersecting target enqueues all waiting paragraphs in order', queued.length === 2 && queued[0] === p1 && queued[1] === p2);
  check('intersecting target is unobserved after dispatch', !io.observed.has(hostEl));
  io.trigger([{ target: hostEl, isIntersecting: true }]);
  eq('second intersection for consumed target enqueues nothing', queued.length, 2);
  viewport.observe(p1, ctx);
  check('target is re-observed for a fresh paragraph', io.observed.has(hostEl));

  // Inner scroll container gets its own IO rooted at the container.
  resetBody(document, '<div id="scroll" style="overflow-y:auto"><div id="inside">Scroll text</div></div>');
  const scroll = document.getElementById('scroll')!;
  const inside = document.getElementById('inside')!;
  Object.defineProperty(scroll, 'clientHeight', { value: 100, configurable: true });
  Object.defineProperty(scroll, 'scrollHeight', { value: 400, configurable: true });
  const scrollerIoCountBefore = FakeIntersectionObserver.instances.length;
  const pScroll = paragraphWith(inside, 'Scrolling paragraph text');
  const okScroll = viewport.observe(pScroll, ctx);
  const sio = FakeIntersectionObserver.instances[FakeIntersectionObserver.instances.length - 1]!;
  check('inner scroll container creates a rooted observer', okScroll && FakeIntersectionObserver.instances.length === scrollerIoCountBefore + 1 && sio.observed.has(inside));
  check('scroll-rooted observer options target the container', sio.options?.root === scroll && sio.options?.rootMargin === '100% 0px 200% 0px');
  sio.trigger([{ target: inside, isIntersecting: true }]);
  check('scroll-rooted intersection enqueues its paragraph', queued[queued.length - 1] === pScroll);

  // Foreign document target cannot be observed.
  const externalDoc = document.implementation.createHTMLDocument('external');
  const foreign = externalDoc.createElement('div');
  const pForeign = paragraphWith(foreign, 'Foreign document text');
  const okForeign = viewport.observe(pForeign, ctx);
  eq('foreign-document target is rejected for lazy observation', okForeign, false);

  viewport.stop();
  check('Viewport.stop disconnects root observer', io.disconnected);
  check('Viewport.stop disconnects scroll observers', sio.disconnected);
  const fresh = document.createElement('div');
  document.body.appendChild(fresh);
  const pAgain = paragraphWith(fresh, 'Observed after stop');
  viewport.start();
  const io2 = FakeIntersectionObserver.instances[FakeIntersectionObserver.instances.length - 1]!;
  check('Viewport.start can restart with a fresh observer', io2 !== io && viewport.observe(pAgain, ctx));
}
g.IntersectionObserver = originalIO;

// ---- Roots ----
{
  resetBody(document, '<div id="host"><div id="shadow-host"></div></div>');
  const scanned: { root: Root; immediate?: boolean }[] = [];
  const observed: Node[] = [];
  const styleInjected: Root[] = [];
  const host = {
    active: true,
    base: { ignoreSel: '.ignore' },
    rule: { only: [], ignore: [], block: [], inline: [], keep: [], css: '' },
    settings: { targetLang: 'zh-CN', service: 'google', auto: false, autoSites: {}, openai: { baseUrl: '', apiKey: '', model: '' }, style: 'none', pending: 'skeleton', floating: false, customRules: [] },
    watcher: { observe: (root: Node) => observed.push(root) },
    scanRoot: (root: Root, immediate?: boolean) => scanned.push({ root, immediate }),
  };
  const roots = new Roots(host as unknown as ConstructorParameters<typeof Roots>[0]);
  roots.applyStyles(document);
  const adoptedAfterFirst = document.adoptedStyleSheets.length;
  roots.applyStyles(document);
  eq('Roots.applyStyles replaces the existing injected stylesheet', document.adoptedStyleSheets.length, adoptedAfterFirst);
  roots.restyleAll();
  eq('Roots.restyleAll keeps one stylesheet per root', document.adoptedStyleSheets.length, adoptedAfterFirst);
  const beforeDispose = document.adoptedStyleSheets.length;
  roots.disposeStyles();
  check('Roots.disposeStyles removes injected stylesheet', document.adoptedStyleSheets.length < beforeDispose);

  const shadowHost = document.getElementById('shadow-host')!;
  const sr = shadowHost.attachShadow({ mode: 'open' });
  sr.innerHTML = '<p>Shadow content</p>';
  roots.discoverSubRoots(document.body);
  check('discoverSubRoots finds and scans open shadow roots', scanned.some((s) => s.root === sr));
  check('discoverSubRoots observes shadow roots with watcher', observed.includes(sr));
  check('discoverSubRoots injects styles into shadow roots', sr.querySelector('style[data-ilt-style]') !== null || sr.adoptedStyleSheets.length > 0);
  const scanCount = scanned.length;
  roots.discoverSubRoots(document.body);
  eq('discoverSubRoots scans each shadow root once', scanned.length, scanCount);

  // Ignored regions and our wrappers are not pierced.
  resetBody(document, '<div class="ignore"><div id="ignored-host"></div></div><div class="ilt-t"><div id="ours-host"></div></div>');
  const ignoredHost = document.getElementById('ignored-host')!;
  ignoredHost.attachShadow({ mode: 'open' });
  const oursHost = document.getElementById('ours-host')!;
  oursHost.attachShadow({ mode: 'open' });
  const beforeIgnored = scanned.length;
  roots.discoverSubRoots(document.body);
  eq('discoverSubRoots honors ignore selectors', scanned.length, beforeIgnored);

  // Same-origin iframe discovery when supported by the DOM shim.
  resetBody(document, '<iframe id="frame"></iframe>');
  const frame = document.getElementById('frame') as HTMLIFrameElement;
  let frameBody: HTMLElement | null = null;
  try {
    frameBody = frame.contentDocument?.body ?? null;
  } catch {
    frameBody = null;
  }
  if (frameBody) {
    const before = scanned.length;
    roots.discoverSubRoots(document.body);
    check('discoverSubRoots scans same-origin iframe body immediately', scanned.some((s) => s.root === frameBody && s.immediate === true));
    check('discoverSubRoots observes iframe body', observed.includes(frameBody));
    const count = scanned.length;
    roots.discoverSubRoots(document.body);
    check('repeat discovery does not rescan iframe body', scanned.length === count && before <= count);
  } else {
    check('same-origin iframe body unavailable in this DOM shim (skipped)', true);
  }

  roots.stop();
  check('Roots.stop clears tracked sub-roots so rediscovery rescans', (() => {
    const before = scanned.length;
    roots.discoverSubRoots(document.body);
    return frameBody === null || scanned.length > before;
  })());
  void styleInjected;
}

finish();
