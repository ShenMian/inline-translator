import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import { Engine, routeKey } from '../core/engine';
import { hydrateCache } from '../lib/cache';
import { langFamily, pageLang } from '../lib/lang';
import { requestToggle, type ContentMessage } from '../lib/messaging';
import { loadSettings } from '../lib/settings';
import { createFloatingButton } from '../ui/floating';

/** Cross-origin iframes we must never touch: anti-bot challenges, payment card fields, and ad slots. */
const BLOCKED_FRAME_RE =
  /(?:^|\.)(?:challenges\.cloudflare\.com|hcaptcha\.com|recaptcha\.net|js\.stripe\.com|hooks\.stripe\.com|doubleclick\.net|googlesyndication\.com)$|\/cdn-cgi\/challenge-platform\/|\/recaptcha\//i;

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  matchAboutBlank: true,
  runAt: 'document_idle',
  async main(ctx) {
    if (!/^(text\/html|application\/xhtml\+xml)$/.test(document.contentType)) return;
    if (document.designMode === 'on') return;
    if (window !== window.top) {
      try {
        // Same-origin iframes are handled by the top-level engine walk to avoid double translation
        if (window.parent.document) return;
      } catch {
        /* cross-origin iframe: initialize independently (all_frames injection) */
      }
      if (BLOCKED_FRAME_RE.test(location.hostname + location.pathname)) return;
      if (window.innerWidth <= 4 || window.innerHeight <= 4) return;
    }

    let settings = await loadSettings();
    await hydrateCache();
    const engine = new Engine(settings);

    let shortcut = '';
    let floating: { host: HTMLElement; sync: () => void; destroy: () => void } | null = null;
    const syncFloating = (show: boolean) => {
      if (window.top !== window) return;
      if (show && !floating) {
        floating = createFloatingButton(
          async () => {
            const result = await requestToggle();
            if (!result.ok) throw new Error(result.error);
          },
          () => engine.retryFailed(),
          () => engine.status(),
          () => shortcut,
        );
      } else if (!show && floating) {
        floating.destroy();
        floating = null;
      }
    };
    const reportState = () => {
      if (window.top !== window) return;
      void browser.runtime.sendMessage({ type: 'state-changed', active: engine.active }).catch(() => {});
    };
    let reportedActive = engine.active;
    engine.onStatus = () => {
      floating?.sync();
      if (engine.active === reportedActive) return;
      reportedActive = engine.active;
      reportState();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) reportState();
    };
    window.addEventListener('pageshow', onPageShow);
    syncFloating(settings.floating);
    // Show the accelerator that is really bound; a conflicting extension may leave the command unassigned
    void browser.runtime
      .sendMessage({ type: 'get-shortcut' })
      .then((info: { shortcut?: string } | undefined) => {
        shortcut = info?.shortcut ?? '';
        floating?.sync();
      })
      .catch(() => {});

    const tryAutoStart = () => {
      if (engine.active) return;
      const host = location.hostname;
      const auto = settings.autoSites[host] ?? settings.auto;
      if (!auto) return;
      const pl = pageLang();
      // In auto mode skip whole pages already in the target language; manual toggle is unrestricted
      if (!pl || pl !== langFamily(settings.targetLang)) engine.start();
    };

    let lastRoute = routeKey(location.href);
    const onSpaNav = () => {
      const cur = routeKey(location.href);
      if (cur === lastRoute) return;
      lastRoute = cur;
      tryAutoStart();
    };
    window.addEventListener('popstate', onSpaNav);
    const nav = (window as { navigation?: EventTarget }).navigation;
    nav?.addEventListener('navigatesuccess', onSpaNav);

    ctx.onInvalidated(() => {
      window.removeEventListener('popstate', onSpaNav);
      window.removeEventListener('pageshow', onPageShow);
      nav?.removeEventListener('navigatesuccess', onSpaNav);
      floating?.destroy();
      engine.destroy();
    });

    browser.runtime.onMessage.addListener((msg: ContentMessage, _sender, sendResponse) => {
      switch (msg?.type) {
        case 'collect-state':
          void browser.runtime.sendMessage({ type: 'state-report', token: msg.token, active: engine.active }).catch(() => {});
          sendResponse({ active: engine.active });
          break;
        case 'set-active':
          engine.setActive(msg.active);
          sendResponse({ active: engine.active });
          break;
        case 'retry':
          engine.retryFailed();
          sendResponse(engine.status());
          break;
        case 'get-state':
          sendResponse({ ...engine.status(), host: location.hostname });
          break;
        case 'settings-changed':
          void loadSettings()
            .then((s) => {
              settings = s;
              engine.updateSettings(s);
              syncFloating(s.floating);
              sendResponse({ ok: true });
            })
            .catch((error) => {
              sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
            });
          return true;
      }
    });

    tryAutoStart();
  },
});
