// DOM unit checks for rich-text serialization and post-translation restoration.
import { createSuite } from './helpers.ts';
import { setupDom, resetBody, patchDomPurify } from './dom.ts';
import type { Token } from '../src/core/types.ts';

const { document } = setupDom();
await patchDomPurify();
const { serializeRun, restore, WRAP_TAGS } = await import('../src/core/serialize.ts');

const { check, eq, deepEq, finish } = createSuite('dom-serialize');

function serializeHtml(
  html: string,
  options: {
    isAtomic?: (el: Element) => boolean;
    shouldSkip?: (el: Element) => boolean;
    preserveNewlines?: boolean;
  } = {},
) {
  resetBody(document, html);
  const root = document.body.firstElementChild!;
  return serializeRun([root], options.isAtomic ?? (() => false), options.shouldSkip, options.preserveNewlines ?? false);
}

function elements(nodes: Node[]): Element[] {
  const out: Element[] = [];
  for (const n of nodes) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      out.push(n as Element);
      out.push(...elements(Array.from(n.childNodes)));
    }
  }
  return out;
}

// ---- serializeRun ----
{
  const res = serializeHtml('<div>Tom &amp; Jerry &lt;3&gt;</div>');
  eq('serializeRun escapes markup characters in rich text', res.rich, 'Tom &amp; Jerry &lt;3&gt;');
  eq('serializeRun keeps raw decoded text', res.text, 'Tom & Jerry <3>');
  deepEq('plain text produces no tokens', res.tokens, []);
}
{
  const res = serializeHtml('<div>  Hello \n\t  world   again  </div>');
  eq('serializeRun collapses whitespace by default', res.text, 'Hello world again');
  eq('serializeRun trimmed rich text matches collapsed text', res.rich, 'Hello world again');

  resetBody(document, '<div id="r"></div>');
  const root = document.getElementById('r')!;
  root.appendChild(document.createTextNode('Line one\r\n\tLine two'));
  const preserved = serializeRun([root], () => false, undefined, true);
  eq('serializeRun preserveNewlines normalizes CRLF and keeps tabs', preserved.text, 'Line one\n\tLine two');
  const collapsed = serializeRun([root], () => false, undefined, false);
  eq('serializeRun non-preserve mode collapses newlines and tabs', collapsed.text, 'Line one Line two');
}
{
  resetBody(
    document,
    `<div><a id="l" href="https://example.com/a" target="_blank" title="tip" onclick="bad()" data-x="1" lang="en" dir="ltr"
       style="color: rgb(1, 2, 3); text-decoration-line: underline">link</a></div>`,
  );
  const root = document.body.firstElementChild!;
  const res = serializeRun([root], () => false);
  const tok = res.tokens[0]!;
  eq('serializeRun wraps anchors as wrap tokens', tok.kind, 'wrap');
  eq('wrap token tag is lower-case', tok.tag, 'a');
  eq('anchor href is preserved', tok.attrs?.href, 'https://example.com/a');
  eq('anchor target is preserved', tok.attrs?.target, '_blank');
  eq('target=_blank gains rel noopener noreferrer', tok.attrs?.rel, 'noopener noreferrer');
  eq('anchor title is preserved', tok.attrs?.title, 'tip');
  eq('anchor lang is preserved', tok.attrs?.lang, 'en');
  eq('anchor dir is preserved', tok.attrs?.dir, 'ltr');
  check('non-allowlisted attributes are dropped', !('onclick' in (tok.attrs ?? {})) && !('data-x' in (tok.attrs ?? {})));
  check('anchor color contributes computed css', (tok.css?.color ?? '').replace(/\s+/g, '') === 'rgb(1,2,3)', tok.css?.color);
  check('anchor text decoration contributes computed css', (tok.css?.['text-decoration-line'] ?? '').includes('underline'), tok.css?.['text-decoration-line']);
  eq('link rich text wraps in numbered pseudo tag', res.rich, '<t0>link</t0>');
}
{
  const existingRel = serializeHtml('<div><a href="https://x.test" target="_blank" rel="noopener">x</a></div>');
  eq('existing rel is not overwritten', existingRel.tokens[0]?.attrs?.rel, 'noopener');
  const mailto = serializeHtml('<div><a href="mailto:user@example.com">mail</a></div>');
  eq('mailto links are allowed', mailto.tokens[0]?.attrs?.href, 'mailto:user@example.com');
  const relative = serializeHtml('<div><a href="/relative/path">rel</a></div>');
  eq('relative links are allowed', relative.tokens[0]?.attrs?.href, '/relative/path');
  for (const bad of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'vbscript:msgbox(1)', 'data:text/html,<b>x</b>']) {
    const res = serializeHtml(`<div><a href="${bad.replace(/"/g, '&quot;')}">bad</a></div>`);
    check(`unsafe URI is stripped: ${bad}`, !('href' in (res.tokens[0]?.attrs ?? {})), JSON.stringify(res.tokens[0]?.attrs));
  }
}
{
  const bold = serializeHtml('<div><span style="font-weight:700">bold</span></div>');
  eq('font-weight >= 600 records bold css', bold.tokens[0]?.css?.['font-weight'], 'bold');
  const semi = serializeHtml('<div><span style="font-weight:600">semi</span></div>');
  eq('font-weight 600 also records bold css', semi.tokens[0]?.css?.['font-weight'], 'bold');
  const normal = serializeHtml('<div><span style="font-weight:500">normal</span></div>');
  eq('font-weight below 600 does not add bold css', normal.tokens[0]?.css?.['font-weight'], undefined);
  const plainSpan = serializeHtml('<div><span>plain</span></div>');
  check('plain span wrapper keeps attrs object and omits css', JSON.stringify(plainSpan.tokens[0]?.attrs) === '{}' && plainSpan.tokens[0]?.css === undefined);
}
{
  const res = serializeHtml('<div>Hello <b>bold <i>nested</i></b> world</div>');
  eq('nested inline wrappers produce nested pseudo tags', res.rich, 'Hello <t0>bold <t1>nested</t1></t0> world');
  eq('nested wrapper text is flattened into text', res.text, 'Hello bold nested world');
  deepEq('nested wrappers receive sequential ids', res.tokens.map((t) => t.tag), ['b', 'i']);
  check('every wrap token keeps an attrs map', res.tokens.every((t) => t.kind === 'wrap' && typeof t.attrs === 'object'));
  check('WRAP_TAGS covers fallback tags', WRAP_TAGS.has('SPAN') && WRAP_TAGS.has('FONT') && WRAP_TAGS.has('RUBY') && !WRAP_TAGS.has('DIV'));
}
{
  const res = serializeHtml('<div>A<b> B </b>C</div>');
  eq('boundary spaces are hoisted outside wrap tags', res.rich, 'A <t0>B</t0> C');
  eq('boundary spaces stay in plain text', res.text, 'A B C');

  const both = serializeHtml('<div><b> hello </b> <i> world </i></div>');
  check(
    'no pseudo tag starts or ends with a boundary space',
    !/<t\d+> | <\/t\d+>/.test(both.rich) && both.rich.includes('<t0>hello</t0>') && both.rich.includes('<t1>world</t1>'),
    both.rich,
  );
}
{
  const res = serializeHtml('<div>A<span id="chip" style="margin-left:8px">Chip</span>B</div>', {
    isAtomic: (el) => el.id === 'chip',
  });
  eq('atomic elements become numbered markers', res.rich, 'A {{0}}B');
  eq('margin-left gap inserts a space into text', res.text, 'A B');
  eq('atomic token keeps element reference', res.tokens[0]?.el, document.getElementById('chip'));
  const wrapGap = serializeHtml('<div>A<b style="margin-right:8px">B</b>C</div>');
  eq('margin-right gap inserts a space after wrapper', wrapGap.rich, 'A<t0>B</t0> C');

  const chipToken = res.tokens[0]!;
  eq('atomic token kind', chipToken.kind, 'atomic');
  eq('atomic token has no wrap tag', chipToken.tag, undefined);
}
{
  const res = serializeHtml(
    '<div>Visible <span class="skip">secret</span><span class="ilt-t">ours</span><span data-ilt-ui="1">ui</span><wbr> text</div>',
    { shouldSkip: (el) => el.classList.contains('skip') },
  );
  eq('shouldSkip removes skipped elements', res.text, 'Visible text');
  check('skipped, ours and data-ilt-ui elements leave no rich markup', !res.rich.includes('secret') && !res.rich.includes('ours') && !res.rich.includes('ui'));
  eq('skipped elements do not allocate tokens', res.tokens.length, 0);
}
{
  const res = serializeHtml('<div>Line one<br>Line two</div>');
  eq('br becomes an atomic token', res.tokens.length, 1);
  eq('br token kind', res.tokens[0]?.kind, 'atomic');
  eq('br token keeps the element', res.tokens[0]?.el?.tagName, 'BR');
  eq('br marker appears in rich text', res.rich, 'Line one{{0}}Line two');
  eq('br contributes newline to text', res.text, 'Line one\nLine two');
}
{
  const res = serializeHtml('<div>A<i class="fa fa-star"></i>B</div>');
  eq('empty element with attributes becomes atomic token', res.tokens.length, 1);
  eq('empty icon token kind', res.tokens[0]?.kind, 'atomic');
  eq('empty icon token keeps the element', res.tokens[0]?.el?.className, 'fa fa-star');
  eq('empty icon marker inserted in rich text', res.rich, 'A{{0}}B');
  const empty = serializeHtml('<div>A<span></span>B</div>');
  eq('empty un-attributed inline element contributes no rich marker', empty.rich, 'AB');
  check(
    'empty un-attributed inline element leaves only an unused wrap token',
    empty.tokens.length === 1 && empty.tokens[0]?.kind === 'wrap' && empty.tokens[0]?.tag === 'span',
  );
}
{
  const res = serializeHtml('<div>Start <article>inside <b>bold</b></article> end<!-- comment --></div>');
  eq('non-wrap containers are traversed transparently', res.rich, 'Start inside <t0>bold</t0> end');
  eq('comments are ignored', res.text, 'Start inside bold end');
}
{
  const res = serializeHtml('<div><font color="red">red</font></div>');
  eq('font tag is wrapped as inline tag', res.tokens[0]?.tag, 'font');
  deepEq('font keeps only allowlisted attributes', res.tokens[0]?.attrs, {});
}

// ---- restore ----
{
  const tokens: Token[] = [
    {
      kind: 'wrap',
      tag: 'a',
      attrs: { href: 'https://example.com', target: '_blank', rel: 'noopener noreferrer' },
      css: { color: 'rgb(1, 2, 3)', 'font-weight': 'bold' },
    },
  ];
  const nodes = restore('你好 <t0>世界</t0>！', tokens);
  eq('restore returns text + element + trailing text nodes', nodes.length, 3);
  eq('leading translated text node preserved', nodes[0]?.textContent, '你好 ');
  const a = nodes[1] as Element;
  eq('restore recreates wrapper tag', a.tagName, 'A');
  eq('restored wrapper carries text', a.textContent, '世界');
  eq('restored wrapper keeps href', a.getAttribute('href'), 'https://example.com');
  eq('restored wrapper keeps rel', a.getAttribute('rel'), 'noopener noreferrer');
  check('restored wrapper applies css color', (a.getAttribute('style') ?? '').includes('color'), a.getAttribute('style') ?? '');
  check('restored wrapper applies bold css', (a.getAttribute('style') ?? '').includes('font-weight'), a.getAttribute('style') ?? '');
  eq('trailing translated text node preserved', nodes[2]?.textContent, '！');
  eq('restored node text matches translation', nodes.map((n) => n.textContent).join(''), '你好 世界！');
}
{
  const tokens: Token[] = [{ kind: 'wrap', tag: 'a', attrs: { href: 'javascript:alert(1)', title: 'ok' } }];
  const nodes = restore('<t0>x</t0>', tokens);
  const a = nodes[0] as Element;
  eq('restore recreates wrapper from tokens', a.tagName, 'A');
  eq('restore strips unsafe href even from supplied tokens', a.getAttribute('href'), null);
  eq('restore keeps safe attributes alongside stripped ones', a.getAttribute('title'), 'ok');
}
{
  const code = document.createElement('code');
  code.textContent = 'x<1>';
  const tokens: Token[] = [
    { kind: 'atomic', el: code },
    { kind: 'wrap', tag: 'b', attrs: {} },
  ];
  const nodes = restore('A {{ 0 }} <t1>B</t1>', tokens);
  eq('restore normalizes whitespace inside atomic markers', nodes.map((n) => n.textContent).join(''), 'A x<1> B');
  const restoredCode = nodes.find((n) => n.nodeName === 'CODE') as Element;
  check('restored atomic is a clone', restoredCode !== undefined && restoredCode !== code);
  eq('restored atomic preserves content', restoredCode.textContent, 'x<1>');
  eq('restored atomic is not the original node in the DOM', code.parentNode, null);
  const b = nodes.find((n) => n.nodeName === 'B') as Element;
  eq('restored wrap around later marker keeps text', b.textContent, 'B');

  const twice = restore('{{0}}{{0}}', [{ kind: 'atomic', el: code }]);
  eq('repeated atomic marker produces two clones', twice.length, 2);
  check('repeated markers clone independently', twice[0] !== twice[1] && twice[0]!.textContent === 'x<1>' && twice[1]!.textContent === 'x<1>');
}
{
  const atom = document.createElement('em');
  atom.textContent = 'atom';
  const nodes = restore('Hello {{0}} world', [{ kind: 'atomic', el: atom }]);
  eq('plain fallback restores atomic marker', nodes.map((n) => n.textContent).join(''), 'Hello atom world');
  const restoredAtom = nodes.find((n) => n.nodeName === 'EM') as Element;
  eq('plain fallback clones atomic content', restoredAtom?.textContent, 'atom');

  const missing = restore('Hello {{5}} world', []);
  eq('out-of-range atomic marker is dropped', missing.map((n) => n.textContent).join(''), 'Hello  world');

  const wrapperOnly = restore('<t0>A</t0>', [{ kind: 'wrap', tag: 'b', attrs: {} }]);
  eq('rich path works when there are no atomic tokens', wrapperOnly.length, 1);
  eq('rich path with no atomics builds wrapper element', wrapperOnly[0]?.nodeName, 'B');

  const unknownTag = restore('A <t9>B</t9>', []);
  eq('unknown pseudo-tag flattens its children', unknownTag.map((n) => n.textContent).join(''), 'A B');
  check('unknown pseudo-tag produces no t9 element', elements(unknownTag).length === 0);
}
{
  const atoms = [0, 1, 2].map((i) => {
    const el = document.createElement('code');
    el.textContent = `c${i}`;
    return { kind: 'atomic' as const, el };
  });
  const nodes = restore('A <t0>B</t0> {{0}}', atoms);
  eq('too many lost markers falls back to plain text', nodes.map((n) => n.textContent).join(''), 'A B c0');
  eq('fallback still recovers present atomic marker', nodes.some((n) => n.nodeName === 'CODE' && n.textContent === 'c0'), true);
  check('fallback does not recreate rich wrapper', !nodes.some((n) => n.nodeName === 'B'));
}
{
  const tokens: Token[] = [{ kind: 'wrap', tag: 'b', attrs: {} }];
  const nodes = restore(
    '<b onclick="evil()">粗</b> <t0 onclick="x">体</t0> <img src="javascript:alert(1)" onerror="x"> <script>alert(1)</script>',
    tokens,
  );
  const els = elements(nodes);
  check('restore never emits script elements', !els.some((e) => e.tagName === 'SCRIPT'));
  check('restore strips event handler attributes', els.every((e) => !Array.from(e.attributes).some((a) => a.name.startsWith('on'))));
  check(
    'restore strips unsafe image sources',
    els.filter((e) => e.tagName === 'IMG').every((e) => e.getAttribute('src') === null),
  );
  const b = els.find((e) => e.tagName === 'B');
  eq('restore keeps allowed styled tag content', b?.textContent, '粗');
  eq('restore keeps allowed pseudo wrapper text', nodes.map((n) => n.textContent).join('').includes('体'), true);
}
{
  const nodes = restore('Tom &amp; Jerry', []);
  eq('plain fallback decodes HTML entities', nodes.map((n) => n.textContent).join(''), 'Tom & Jerry');
  deepEq('empty translation returns no nodes', restore('', []), []);
  deepEq('whitespace-only translation returns no nodes', restore('   \n ', []), []);
}
{
  // Full serializer → restorer round trip.
  resetBody(
    document,
    `<p id="src">Hello <a href="https://example.com" target="_blank" style="color: rgb(1, 2, 3)">world</a> and <b style="font-weight:700">bold</b></p>`,
  );
  const src = document.getElementById('src')!;
  const res = serializeRun([src], () => false);
  const translated = '你好 <t0>世界</t0> 和 <t1>粗体</t1>';
  const nodes = restore(translated, res.tokens);
  eq('round trip restores translated text content', nodes.map((n) => n.textContent).join(''), '你好 世界 和 粗体');
  const els = elements(nodes);
  eq('round trip recreates one element per wrap token', els.length, 2);
  eq('round trip preserves anchor tag', els[0]?.tagName, 'A');
  eq('round trip preserves anchor href', els[0]?.getAttribute('href'), 'https://example.com');
  eq('round trip preserves bold tag', els[1]?.tagName, 'B');
  const b = els[1]!;
  check('round trip applies captured bold styling', (b.getAttribute('style') ?? '').includes('font-weight'), b.getAttribute('style') ?? '');
}

finish();
