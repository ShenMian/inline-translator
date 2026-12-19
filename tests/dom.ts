import { Window } from 'happy-dom';

export type DomEnv = {
  window: InstanceType<typeof Window>;
  document: Document;
};

/** Install a happy-dom window/document and the browser globals the source modules touch. */
export function setupDom(
  html = '<!doctype html><html><head></head><body></body></html>',
  url = 'https://example.com/',
): DomEnv {
  const window = new Window({ url });
  const document = window.document;
  document.write(html);

  // happy-dom leaves display unset for default-inline tags; real browsers compute "inline".
  const rawGetComputedStyle = window.getComputedStyle.bind(window) as unknown as (
    node: Element,
    pseudo?: string | null,
  ) => CSSStyleDeclaration;
  const patchedGetComputedStyle = ((node: Element, pseudo?: string | null): CSSStyleDeclaration => {
    const cs = rawGetComputedStyle(node, pseudo ?? undefined);
    const needsWrap = !cs.display || ((!cs.overflowX || !cs.overflowY) && !!cs.overflow);
    if (!needsWrap) return cs;
    return new Proxy(cs, {
      get(target, prop) {
        if (prop === 'display' && !Reflect.get(target, 'display', target)) return 'inline';
        const value = Reflect.get(target, prop, target) as unknown;
        if ((prop === 'overflowX' || prop === 'overflowY') && !value) {
          const overflow = Reflect.get(target, 'overflow', target) as unknown;
          if (typeof overflow === 'string' && overflow) return overflow;
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }) as unknown as typeof globalThis.getComputedStyle;
  (window as unknown as { getComputedStyle: typeof globalThis.getComputedStyle }).getComputedStyle = patchedGetComputedStyle;

  const g = globalThis as Record<string, unknown>;
  const globals: Record<string, unknown> = {
    window,
    document,
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    SVGElement: window.SVGElement,
    Document: window.Document,
    DocumentFragment: window.DocumentFragment,
    ShadowRoot: window.ShadowRoot,
    Text: window.Text,
    Comment: window.Comment,
    DOMParser: window.DOMParser,
    Range: window.Range,
    NodeFilter: window.NodeFilter,
    MutationObserver: window.MutationObserver,
    ResizeObserver: window.ResizeObserver,
    IntersectionObserver: window.IntersectionObserver,
    CSSStyleSheet: window.CSSStyleSheet,
    Event: window.Event,
    CustomEvent: window.CustomEvent,
    HTMLIFrameElement: window.HTMLIFrameElement,
    location: window.location,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    requestIdleCallback: (cb: () => void) => setTimeout(cb, 0),
  };
  for (const [key, value] of Object.entries(globals)) {
    try {
      g[key] = value;
    } catch {
      /* some host globals are non-writable; individual lookups still fall back to window */
    }
  }
  return { window, document: document as unknown as Document };
}

export function resetBody(document: Document, html: string): void {
  document.body.innerHTML = html;
}

/** happy-dom + DOMPurify drops leading text nodes from a DocumentFragment; sanitize via a wrapper div. */
export async function patchDomPurify(): Promise<void> {
  const mod = await import('dompurify');
  const purify = mod.default as unknown as {
    sanitize: (dirty: unknown, cfg?: Record<string, unknown>) => unknown;
    __iltTestPatched?: boolean;
  };
  if (purify.__iltTestPatched) return;
  const original = purify.sanitize.bind(purify);
  purify.sanitize = (dirty: unknown, cfg?: Record<string, unknown>) => {
    const node = dirty as Node | null;
    if (cfg?.RETURN_DOM_FRAGMENT && node && node.nodeType === 11) {
      const wrapper = document.createElement('div');
      while (node.firstChild) wrapper.appendChild(node.firstChild);
      return original(wrapper, cfg);
    }
    return original(dirty, cfg);
  };
  purify.__iltTestPatched = true;
}

export function el(document: Document, tag: string, style = ''): HTMLElement {
  const node = document.createElement(tag) as HTMLElement;
  if (style) node.setAttribute('style', style);
  return node;
}
