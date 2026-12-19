// Unit checks for scroll-anchor capture/restore with mocked layout geometry.
import { createSuite } from './helpers.ts';
import { setupDom, resetBody } from './dom.ts';
import type { Paragraph } from '../src/core/types.ts';

const { document, window } = setupDom();
const { captureScrollAnchor, restoreScrollAnchor } = await import('../src/core/scroll.ts');

const { check, eq, deepEq, finish } = createSuite('scroll');

function paragraphFor(el: Element): Paragraph {
  const text = document.createTextNode('Scroll paragraph text');
  el.appendChild(text);
  return {
    root: el,
    nodes: [text],
    anchor: el,
    text: 'Scroll paragraph text',
    rich: 'Scroll paragraph text',
    tokens: [],
    hash: 'h',
  };
}

function setRect(el: Element, rect: { top: number; bottom?: number; left?: number; right?: number; width?: number; height?: number }): void {
  const full = {
    top: rect.top,
    left: rect.left ?? 0,
    width: rect.width ?? 100,
    height: rect.height ?? 20,
    right: rect.right ?? (rect.left ?? 0) + (rect.width ?? 100),
    bottom: rect.bottom ?? rect.top + (rect.height ?? 20),
  };
  Object.defineProperty(el, 'getBoundingClientRect', { value: () => full, configurable: true });
}

function defineProp(obj: object, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, configurable: true, writable: true });
}

const elementFromPoint = (document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint.bind(document);
const originalScrollBy = window.scrollBy;

// hidden document captures nothing
{
  resetBody(document, '<div id="p">Hello</div>');
  const p = paragraphFor(document.getElementById('p')!);
  defineProp(document, 'hidden', true);
  eq('hidden document returns null anchor', captureScrollAnchor([p]), null);
  defineProp(document, 'hidden', false);
}

// viewport anchor capture and restore
{
  resetBody(document, '<div id="p">Hello</div><div id="target">Target</div><div id="fixed">Fixed</div>');
  const p = paragraphFor(document.getElementById('p')!);
  const target = document.getElementById('target')!;
  const fixed = document.getElementById('fixed')!;
  defineProp(window, 'scrollY', 0);
  setRect(p.anchor as Element, { top: 100 });
  eq('page top with scrollY=0 returns no viewport anchor', captureScrollAnchor([p]), null);

  defineProp(window, 'scrollY', 120);
  defineProp(window, 'innerWidth', 1000);
  defineProp(window, 'innerHeight', 800);
  setRect(target, { top: 50 });
  setRect(fixed, { top: 10 });
  fixed.setAttribute('style', 'position:fixed');
  const points: [number, number][] = [];
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    writable: true,
    value: (x: number, y: number) => {
      points.push([x, y]);
      if (y === 200) return fixed; // ratio .25 hits a fixed bar
      if (y === 400) return target; // ratio .5 hits content
      return null;
    },
  });
  const anchor = captureScrollAnchor([p]);
  check('viewport anchor skips fixed hits and chooses the next sample', anchor !== null && anchor.el === target && anchor.scroller === null && anchor.top === 50);
  check(
    'viewport anchor samples center x and expected ratios',
    points.length === 2 && points[0]![0] === 500 && points[0]![1] === 200 && points[1]![0] === 500 && points[1]![1] === 400,
    JSON.stringify(points),
  );

  // Restore behavior with scrollBy spy.
  let scrolled: [number, number] | null = null;
  defineProp(window, 'scrollBy', (x: number, y: number) => {
    scrolled = [x, y];
  });
  setRect(target, { top: 150 });
  restoreScrollAnchor(anchor!);
  deepEq('restoreScrollAnchor scrolls viewport by layout delta', scrolled, [0, 100]);

  scrolled = null;
  setRect(target, { top: 51 });
  restoreScrollAnchor(anchor!);
  eq('restoreScrollAnchor ignores sub-pixel-ish 1px delta', scrolled, null);

  scrolled = null;
  setRect(target, { top: 1650 });
  restoreScrollAnchor(anchor!);
  eq('restoreScrollAnchor ignores huge layout churn deltas', scrolled, null);

  const disconnectedTarget = anchor!.el;
  disconnectedTarget.remove();
  scrolled = null;
  setRect(disconnectedTarget, { top: 300 });
  restoreScrollAnchor(anchor!);
  eq('restoreScrollAnchor does nothing when anchor element is disconnected', scrolled, null);

  // Affects viewport check: paragraph below viewport yields no anchor.
  resetBody(document, '<div id="below">Below</div>');
  const below = paragraphFor(document.getElementById('below')!);
  setRect(below.anchor as Element, { top: 900 });
  eq('paragraph fully below viewport yields no anchor', captureScrollAnchor([below]), null);

  // Only our own elements at sample points also yields no anchor.
  resetBody(document, '<div id="p2">Hello</div><div class="ilt-t" id="ours">Ours</div>');
  const p2 = paragraphFor(document.getElementById('p2')!);
  setRect(p2.anchor as Element, { top: 100 });
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    writable: true,
    value: () => document.getElementById('ours'),
  });
  eq('only our wrapper at sample points yields no anchor', captureScrollAnchor([p2]), null);
}

// inner scroll container anchor
{
  resetBody(document, '<div id="scroller" style="overflow:auto"><div id="inside">Inside text</div><div id="hit">Hit text</div></div>');
  const scroller = document.getElementById('scroller')!;
  const inside = document.getElementById('inside')!;
  const hit = document.getElementById('hit')!;
  defineProp(scroller, 'scrollTop', 20);
  defineProp(scroller, 'clientHeight', 300);
  defineProp(scroller, 'scrollHeight', 1000);
  setRect(scroller, { top: 100, left: 10, width: 400, height: 300, bottom: 400, right: 410 });
  setRect(inside, { top: 150 });
  setRect(hit, { top: 150 });
  setRect(hit, { top: 160, left: 20, right: 120, width: 100, height: 20 });
  const p = paragraphFor(inside);
  // paragraphFor appends text to inside; anchor is element inside.
  const scrollPoints: [number, number][] = [];
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    writable: true,
    value: (x: number, y: number) => {
      scrollPoints.push([x, y]);
      return hit;
    },
  });
  const anchor = captureScrollAnchor([p]);
  check('scroll container anchor records scroller and hit element', anchor !== null && anchor.el === hit && anchor.scroller === scroller && anchor.top === 160);
  check(
    'scroll container samples inside the scroller bounds',
    scrollPoints.length >= 1 && scrollPoints[0]![0] === 210 && scrollPoints[0]![1] === 190,
    JSON.stringify(scrollPoints),
  );

  setRect(hit, { top: 230 });
  restoreScrollAnchor(anchor!);
  eq('restoreScrollAnchor adjusts inner scroller scrollTop', scroller.scrollTop, 90);

  setRect(hit, { top: 1500 });
  restoreScrollAnchor(anchor!);
  eq('restoreScrollAnchor ignores abnormally large inner scroll delta', scroller.scrollTop, 90);

  // Hit outside scroller is rejected.
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    writable: true,
    value: () => document.body,
  });
  eq('hit outside the scroller is rejected', captureScrollAnchor([p]), null);
}

Object.defineProperty(document, 'elementFromPoint', { configurable: true, writable: true, value: elementFromPoint });
defineProp(window, 'scrollBy', originalScrollBy);
finish();
