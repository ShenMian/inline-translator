// DOM unit checks for CSS injection, pending indicators and translation rendering.
import { createSuite } from './helpers.ts';
import { setupDom, resetBody, patchDomPurify } from './dom.ts';
import type { Paragraph } from '../src/core/types.ts';

const { document } = setupDom();
await patchDomPurify();
const render = await import('../src/core/render.ts');

const { check, eq, deepEq, finish } = createSuite('dom-render');

function makeP(root: Element, text: string, extra: Partial<Paragraph> = {}): Paragraph {
  while (root.firstChild) root.removeChild(root.firstChild);
  const node = document.createTextNode(text);
  root.appendChild(node);
  return {
    root,
    nodes: [node],
    anchor: node,
    text: text.trim(),
    rich: text.trim(),
    tokens: [],
    hash: 'h',
    ...extra,
  };
}

function sandbox(html: string): HTMLElement {
  resetBody(document, `<div id="sandbox">${html}</div>`);
  return document.getElementById('sandbox')!;
}

// styleCss
{
  const styles = [
    'none', 'underline', 'dashed', 'dotted', 'wavy', 'highlight', 'blockquote', 'solidBorder', 'paper',
    'background', 'dividingLine', 'weakening', 'grey', 'italic', 'bold', 'mask', 'opacity',
  ] as const;
  const base = render.styleCss('none');
  check('styleCss base includes wrapper and pending styles', base.includes('.ilt-t{') && base.includes('.ilt-p{') && base.includes('@keyframes ilt-spin'));
  check('styleCss none has no theme addition', base.trim().endsWith('}') && !base.includes('#ffff00'));
  check('styleCss underline adds wavy/underline decoration', render.styleCss('underline').includes('#72ece9'));
  check('styleCss highlight adds yellow background', render.styleCss('highlight').includes('#ffff00'));
  check('styleCss bold sets inner font weight', render.styleCss('bold').includes('font-weight:bold'));
  check('styleCss wavy sets wavy text decoration', render.styleCss('wavy').includes('text-decoration-style:wavy'));
  check('styleCss mask uses blur filter', render.styleCss('mask').includes('filter:blur(5px)'));
  check('styleCss opacity uses opacity filter', render.styleCss('opacity').includes('filter:opacity(.1)'));
  const outputs = styles.map((s) => render.styleCss(s));
  check('every theme includes the shared base CSS', outputs.every((css) => css.startsWith(base)));
  eq('every style theme produces distinct CSS', new Set(outputs).size, styles.length);
}

// injectStyles + dispose
{
  resetBody(document, '<p>hello</p>');
  const beforeStyleEls = document.head.querySelectorAll('style[data-ilt-style]').length;
  const beforeAdopted = document.adoptedStyleSheets?.length ?? 0;
  const dispose = render.injectStyles(document, '.custom-rule{color:red}', 'highlight');
  const styleEl = document.head.querySelector('style[data-ilt-style]') as HTMLStyleElement | null;
  const adopted = Array.from(document.adoptedStyleSheets ?? []) as CSSStyleSheet[];
  const css = styleEl ? styleEl.textContent ?? '' : adopted.map((s) => Array.from(s.cssRules).map((r) => r.cssText).join('\n')).join('\n');
  check(
    'injectStyles adds CSS to the document',
    css.includes('.custom-rule') && css.includes('.ilt-t') && css.includes('#ffff00'),
    css.length > 0 ? `len=${css.length}` : 'empty css',
  );
  if (styleEl) {
    eq('injectStyles marks its style element', styleEl.getAttribute('data-ilt-style'), '');
    eq('injectStyles appends style element to head', styleEl.parentNode, document.head);
  }
  dispose();
  check('dispose removes the injected style element', document.head.querySelectorAll('style[data-ilt-style]').length === beforeStyleEls);
  check('dispose removes the adopted stylesheet', (document.adoptedStyleSheets?.length ?? 0) === beforeAdopted);
}

// renderPending / removePending
{
  const box = sandbox('<p id="p">Hello pending</p>');
  const p = makeP(document.getElementById('p')!, 'Hello pending');
  check('normal paragraph has no external insertion spot', !render.hasExternalSpot(p));
  render.renderPending(p);
  const pending = p.pending;
  check('renderPending creates and records a pending element', pending !== undefined && pending.isConnected && p.pending === pending);
  eq('pending element is inserted after the anchor', pending!.previousSibling, p.anchor);
  check('pending element has spinner classes', pending!.classList.contains('ilt-p') && pending!.classList.contains('notranslate'));
  eq('pending element carries translate=no', pending!.getAttribute('translate'), 'no');
  eq('pending element carries aria-hidden', pending!.getAttribute('aria-hidden'), 'true');
  eq('pending element carries our MARK expando', (pending as unknown as Record<string, unknown>).__ilt__, true);
  render.renderPending(p);
  eq('renderPending does not duplicate an existing pending node', box.querySelectorAll('.ilt-p').length, 1);
  check('second renderPending keeps the same element', p.pending === pending);
  render.removePending(p);
  eq('removePending clears the paragraph pointer', p.pending, undefined);
  eq('removePending removes the DOM node', box.querySelectorAll('.ilt-p').length, 0);
  render.removePending(p);
}
{
  const box = sandbox('<div id="host"><p id="p" style="overflow:hidden">Clipped text</p></div>');
  const p = makeP(document.getElementById('p')!, 'Clipped text');
  check('clipped root is reported as an external insertion spot', render.hasExternalSpot(p));
  render.renderPending(p);
  check('external pending element is inserted next to the clipped root', p.pending?.parentNode === p.root.parentNode && p.pending?.previousSibling === p.root);
  render.removePending(p);
}

// renderPendingSkeleton
{
  const box = sandbox('<p id="p">Hello skeleton</p>');
  const p = makeP(document.getElementById('p')!, 'Hello skeleton');
  render.renderPendingSkeleton(p, []);
  eq('skeleton with no measured lines renders nothing', p.pending, undefined);

  render.renderPendingSkeleton(p, [
    { width: 100.4, height: 20 },
    { width: 50.2, height: 10 },
  ]);
  const sk = p.pending!;
  check('skeleton wrapper uses skeleton classes', sk.classList.contains('ilt-p-sk') && sk.classList.contains('notranslate'));
  check('prose paragraph skeleton is block-level', !sk.classList.contains('ilt-inline'));
  const bars = Array.from(sk.querySelectorAll('.ilt-p-l')) as HTMLElement[];
  eq('skeleton creates one bar per source line', bars.length, 2);
  eq('first skeleton bar width rounds pixels', bars[0]?.style.width, '100px');
  eq('second skeleton bar width rounds pixels', bars[1]?.style.width, '50px');
  eq('first skeleton bar height scales with line height', bars[0]?.style.height, '12px');
  eq('second skeleton bar height scales with line height', bars[1]?.style.height, '6px');
  eq('non-last skeleton bar reserves bottom gap', bars[0]?.style.marginBottom, '8px');
  eq('last skeleton bar has no bottom margin', bars[1]?.style.marginBottom, '0px');
  render.renderPendingSkeleton(p, [{ width: 10, height: 10 }]);
  eq('renderPendingSkeleton does not duplicate an existing skeleton', box.querySelectorAll('.ilt-p-sk').length, 1);
  render.removePending(p);
  eq('removePending removes skeleton wrapper', box.querySelectorAll('.ilt-p-sk').length, 0);
}
{
  const box = sandbox('<span id="s">Short label</span>');
  const p = makeP(document.getElementById('s')!, 'Short label');
  render.renderPendingSkeleton(p, [
    { width: 90, height: 18 },
    { width: 40, height: 18 },
  ]);
  const sk = p.pending!;
  check('short inline label skeleton is inline', sk.classList.contains('ilt-p-sk') && sk.classList.contains('ilt-inline'));
  eq('inline skeleton uses only the first source line', sk.querySelectorAll('.ilt-p-l').length, 1);
  eq('inline skeleton first bar width matches first line', (sk.querySelector('.ilt-p-l') as HTMLElement).style.width, '90px');
  render.removePending(p);
  eq('inline skeleton cleanup removes node', box.querySelectorAll('.ilt-p-sk').length, 0);
}

// measureLines
{
  const box = sandbox('<p id="p">Measure this text</p>');
  const p = makeP(document.getElementById('p')!, 'Measure this text');
  const originalCreateRange = document.createRange;
  let startNode: Node | null = null;
  let endNode: Node | null = null;
  const rectList = [
    { width: 0.5, height: 10, top: 0, left: 0, right: 0.5 },
    { width: 100, height: 20, top: 10, left: 5, right: 105 },
    { width: 100, height: 0.5, top: 12, left: 5, right: 105 },
    { width: 50, height: 18, top: 10.8, left: 100, right: 150 },
    { width: 80, height: 16, top: 50, left: 0, right: 80 },
  ];
  (document as unknown as { createRange: () => unknown }).createRange = () => ({
    setStartBefore: (node: Node) => {
      startNode = node;
    },
    setEndAfter: (node: Node) => {
      endNode = node;
    },
    getClientRects: () => rectList,
  });
  const lines = render.measureLines(p.nodes, p.anchor);
  (document as unknown as { createRange: unknown }).createRange = originalCreateRange;
  eq('measureLines sets the range start to the first node', startNode, p.nodes[0]);
  eq('measureLines sets the range end after the anchor', endNode, p.anchor);
  deepEq('measureLines merges rects on the same visual line and ignores tiny rects', lines, [
    { width: 145, height: 20 },
    { width: 80, height: 16 },
  ]);
  const emptyBoxP = makeP(document.createElement('span'), 'No rects');
  const saved = document.createRange;
  (document as unknown as { createRange: () => unknown }).createRange = () => ({
    setStartBefore: () => {},
    setEndAfter: () => {},
    getClientRects: () => [],
  });
  deepEq('measureLines returns empty array when there are no rects', render.measureLines(emptyBoxP.nodes, emptyBoxP.anchor), []);
  (document as unknown as { createRange: unknown }).createRange = saved;
  void box;
}

// hasExternalSpot variants
{
  sandbox('<div id="wrap"><span id="chip" style="display:inline-flex">Chip</span></div>');
  const chipP = makeP(document.getElementById('chip')!, 'Chip');
  check('inline-flex root uses external sibling spot', render.hasExternalSpot(chipP));
  const p1 = makeP(document.getElementById('wrap')!, 'normal');

  sandbox('<div id="outer" style="display:inline-flex"><span id="inner">Inner</span></div>');
  const innerP = makeP(document.getElementById('inner')!, 'Inner');
  check('paragraph inside an inline-flex ancestor uses external spot', render.hasExternalSpot(innerP));

  const normal = makeP(document.createElement('span'), 'normal');
  document.body.appendChild(normal.root);
  check('inline span root is not an external spot', !render.hasExternalSpot(normal));
  void p1;
}

// renderTranslation
{
  const box = sandbox('<div id="host"><p id="p">Hello render</p></div>');
  const root = document.getElementById('p')! as HTMLElement;
  const p = makeP(root, 'Hello render');
  const translated = document.createTextNode('你好渲染');
  render.renderTranslation(p, [translated], 'zh-CN');
  const w = p.wrapper!;
  eq('renderTranslation wraps translation in a font element', w?.tagName, 'FONT');
  check('wrapper carries our classes and notranslate', w.classList.contains('ilt-t') && w.classList.contains('notranslate') && w.classList.contains('ilt-block'));
  eq('wrapper has translate=no', w.getAttribute('translate'), 'no');
  eq('wrapper lang attribute uses target language', w.getAttribute('lang'), 'zh-CN');
  eq('wrapper block direction attr is ltr', w.getAttribute('dir'), 'ltr');
  eq('wrapper carries MARK expando', (w as unknown as Record<string, unknown>).__ilt__, true);
  const inner = w.querySelector('.ilt-i')!;
  eq('inner translation span has dir ltr', inner.getAttribute('dir'), 'ltr');
  eq('inner span contains translated nodes', inner.textContent, '你好渲染');
  eq('wrapper inserted after anchor inside root', w.previousSibling, p.anchor);
  eq('wrapper parent is the paragraph root', w.parentNode, root);
  eq('DOM total translation text is preserved', w.textContent, '你好渲染');

  const replacement = document.createTextNode('第二次');
  render.renderTranslation(p, [replacement], 'zh-CN');
  eq('re-rendering removes the previous wrapper first', box.querySelectorAll('.ilt-t').length, 1);
  eq('re-render updates wrapper text', p.wrapper?.textContent, '第二次');
  render.removeWrapper(p);
  eq('removeWrapper removes wrapper from DOM', box.querySelectorAll('.ilt-t').length, 0);
  eq('removeWrapper clears wrapper reference', p.wrapper, undefined);
  eq('anchor remains in root after wrapper removal', p.anchor.parentNode, root);
}
{
  const box = sandbox('<div id="host"><span id="s">Label</span></div>');
  const root = document.getElementById('s')! as HTMLElement;
  const p = makeP(root, 'Label');
  render.renderTranslation(p, [document.createTextNode('标签')], 'ja');
  const w = p.wrapper!;
  check('short inline label gets inline wrapper classes', w.classList.contains('ilt-inline') && !w.classList.contains('ilt-block'));
  const sep = w.querySelector('.ilt-s');
  check('inline wrapper prepends a space separator when anchor lacks trailing space', sep !== null && sep.textContent === ' ');
  eq('inline wrapper text includes separator and translation', w.textContent, ' 标签');
  eq('inline wrapper inner dir is ltr', w.querySelector('.ilt-i')?.getAttribute('dir'), 'ltr');
  render.removeWrapper(p);
  eq('inline wrapper removed cleanly', box.querySelectorAll('.ilt-t').length, 0);
}
{
  sandbox('<div id="host"><span id="s"></span></div>');
  const root = document.getElementById('s')! as HTMLElement;
  const p = makeP(root, 'Label ');
  render.renderTranslation(p, [document.createTextNode('标签')], 'ja');
  eq('inline wrapper skips separator when anchor ends with whitespace', p.wrapper?.querySelector('.ilt-s'), null);
  eq('inline wrapper text without separator is translation only', p.wrapper?.textContent, '标签');
  render.removeWrapper(p);
}
{
  sandbox('<div id="host"><p id="p" style="text-align:left;direction:ltr">Hello RTL</p></div>');
  const root = document.getElementById('p')! as HTMLElement;
  const p = makeP(root, 'Hello RTL');
  render.renderTranslation(p, [document.createTextNode('مرحبا')], 'ar');
  const w = p.wrapper!;
  eq('RTL block wrapper gets dir rtl', w.getAttribute('dir'), 'rtl');
  eq('RTL inner span gets dir rtl', w.querySelector('.ilt-i')?.getAttribute('dir'), 'rtl');
  eq('RTL block applies start alignment', w.style.textAlign, 'start');
  eq('RTL block pushes margin to auto left', w.style.marginLeft, 'auto');
  render.removeWrapper(p);
}
{
  sandbox('<div id="host"><div id="pre" style="white-space:pre-wrap">Pre line\nsecond</div></div>');
  const root = document.getElementById('pre')! as HTMLElement;
  const p = makeP(root, 'Pre line\nsecond', { preWhitespace: 'pre-wrap' });
  render.renderTranslation(p, [document.createTextNode('预格式')], 'zh-CN');
  eq('pre-wrap paragraph wrapper preserves after-space wrapping', p.wrapper?.style.whiteSpace, 'pre-wrap');
  render.removeWrapper(p);

  sandbox('<div id="host"><div id="pre2">Pre two</div></div>');
  const root2 = document.getElementById('pre2')! as HTMLElement;
  const p2 = makeP(root2, 'Pre two', { preWhitespace: 'pre' });
  render.renderTranslation(p2, [document.createTextNode('预二')], 'zh-CN');
  eq('pre whitespace mode maps to pre-wrap', p2.wrapper?.style.whiteSpace, 'pre-wrap');
  render.removeWrapper(p2);
}
{
  sandbox('<div id="host"><p id="p" style="overflow:hidden">Clipped render</p></div>');
  const root = document.getElementById('p')! as HTMLElement;
  const p = makeP(root, 'Clipped render');
  render.renderTranslation(p, [document.createTextNode('裁剪')], 'zh-CN');
  eq('clipped paragraph wrapper is inserted as a sibling after root', p.wrapper?.parentNode, root.parentNode);
  eq('clipped wrapper follows the clipped root', p.wrapper?.previousSibling, root);
  render.removeWrapper(p);
}
{
  // Multi-child article body inside a flex container (e.g. Substack drop-cap first <p> with overflow:clip):
  // keep the translation directly after the paragraph rather than hoisting it out of the article body.
  sandbox('<div id="flex" style="display:flex"><div id="body"><p id="p1" style="overflow:clip">First paragraph</p><p id="p2">Second paragraph</p></div></div>');
  const body = document.getElementById('body')! as HTMLElement;
  const p1 = makeP(document.getElementById('p1')!, 'First paragraph');
  render.renderTranslation(p1, [document.createTextNode('第一段')], 'zh-CN');
  eq('clipped first paragraph in multi-child body stays inside body', p1.wrapper?.parentNode, body);
  eq('clipped first paragraph wrapper immediately follows first paragraph', p1.wrapper?.previousSibling, p1.root);
  render.removeWrapper(p1);
}
{
  // Single-child flex item wrapping a clipped root still promotes the wrapper beside that flex item.
  sandbox('<div id="flex" style="display:flex"><div id="item"><p id="p" style="overflow:hidden">Only child</p></div></div>');
  const flex = document.getElementById('flex')! as HTMLElement;
  const item = document.getElementById('item')! as HTMLElement;
  const p = makeP(document.getElementById('p')!, 'Only child');
  render.renderTranslation(p, [document.createTextNode('唯一子元素')], 'zh-CN');
  eq('clipped sole child inside flex item promotes wrapper to flex container', p.wrapper?.parentNode, flex);
  eq('promoted wrapper follows the flex item', p.wrapper?.previousSibling, item);
  render.removeWrapper(p);
}
{
  const box = sandbox('<div id="chip" style="display:inline-flex">Chip</div>');
  const root = document.getElementById('chip')! as HTMLElement;
  const p = makeP(root, 'Chip');
  render.renderTranslation(p, [document.createTextNode('芯片')], 'zh-CN');
  eq('inline-flex root translation lands next to the label', p.wrapper?.parentNode, box);
  eq('inline-flex label wrapper follows the label', p.wrapper?.previousSibling, root);
  render.removeWrapper(p);
}
{
  const box = sandbox('<div id="flex" style="display:flex;flex-direction:column">Row item</div>');
  const root = document.getElementById('flex')! as HTMLElement;
  const p = makeP(root, 'Row item');
  render.renderTranslation(p, [document.createTextNode('行项目')], 'zh-CN');
  const group = p.group!;
  check('grouped flex paragraph inserts an ilt-g slot group', group !== undefined && group.tagName === 'FONT' && group.classList.contains('ilt-g'));
  eq('group contains the original run and wrapper', group.querySelectorAll('.ilt-t').length, 1);
  eq('group preserves original text and adds wrapper', group.textContent, 'Row item 行项目');
  eq('group is the wrapper parent', p.wrapper?.parentNode, group);
  render.removeWrapper(p);
  eq('removeWrapper unwraps group back into flex parent', box.querySelectorAll('.ilt-g').length, 0);
  eq('flex parent keeps original source node after group removal', box.textContent, 'Row item');
  check('grouped wrapper was removed', box.querySelectorAll('.ilt-t').length === 0 && p.group === undefined);
}
{
  const box = sandbox(
    '<div id="host"><p id="src"><span class="carrier" style="font-size:20px;color:rgb(9, 9, 9)">Styled text</span></p></div>',
  );
  const pRoot = document.getElementById('src')! as HTMLElement;
  const span = pRoot.querySelector('span')!;
  const p: Paragraph = {
    root: pRoot,
    nodes: [span],
    anchor: span,
    text: 'Styled text',
    rich: '<t0>Styled text</t0>',
    tokens: [],
    hash: 'h',
  };
  render.renderTranslation(p, [document.createTextNode('样式文本')], 'zh-CN');
  const w = p.wrapper!;
  eq('source carrier font size copied onto wrapper', w.style.getPropertyValue('font-size'), '20px');
  check('source carrier color copied onto wrapper', w.style.getPropertyValue('color').includes('9'), w.style.getPropertyValue('color'));
  render.removeWrapper(p);
  void box;
}
{
  const box = sandbox('<div id="host"><p id="unclamp">Unclamped text</p></div>');
  const ancestor = document.getElementById('host')! as HTMLElement;
  ancestor.setAttribute('data-ilt-unclamp', '');
  const p = makeP(document.getElementById('unclamp')!, 'Unclamped text', { unclamped: [ancestor] });
  render.removeWrapper(p);
  check('removeWrapper clears unclamp attribute when no wrapper remains', !ancestor.hasAttribute('data-ilt-unclamp'));
  check('removeWrapper clears unclamped list', p.unclamped === undefined);

  ancestor.setAttribute('data-ilt-unclamp', '');
  const other = document.createElement('font');
  other.className = 'ilt-t';
  ancestor.appendChild(other);
  const p2 = makeP(document.createElement('p'), 'Second text', { unclamped: [ancestor] });
  document.getElementById('host')!.appendChild(p2.root);
  render.removeWrapper(p2);
  check('removeWrapper keeps unclamp attribute when another wrapper remains', ancestor.hasAttribute('data-ilt-unclamp'));
  void box;
}

finish();
