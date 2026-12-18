import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import { Engine, routeKey, type EngineStatus } from '../core/engine';
import { hydrateCache } from '../lib/cache';
import { langFamily, pageLang } from '../lib/lang';
import { requestToggle, type ContentMessage } from '../lib/messaging';
import { loadSettings, type Settings } from '../lib/settings';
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
    }

    let settings: Settings | null = null;
    let engine: Engine | null = null;
    let pendingActive: boolean | null = null;
    let pendingRetry = false;
    let shortcut = '';
    let floating: { host: HTMLElement; sync: () => void; destroy: () => void } | null = null;

    const inactiveStatus = (): EngineStatus => ({
      active: false,
      busy: false,
      failed: 0,
      error: '',
      errorRetryable: true,
    });
    const currentStatus = (): EngineStatus => engine?.status() ?? inactiveStatus();
    const currentActive = (): boolean => engine?.active ?? pendingActive ?? false;
    const syncFloating = (show: boolean) => {
      if (window.top !== window) return;
      if (show && !floating) {
        floating = createFloatingButton(
          async () => {
            const result = await requestToggle();
            if (!result.ok) throw new Error(result.error);
          },
          () => engine?.retryFailed(),
          () => currentStatus(),
          () => shortcut,
        );
      } else if (!show && floating) {
        floating.destroy();
        floating = null;
      }
    };

    // Register before async storage/cache work so early toggles from the top frame are not missed.
    browser.runtime.onMessage.addListener((msg: ContentMessage, _sender, sendResponse) => {
      switch (msg?.type) {
        case 'collect-state':
          void browser.runtime
            .sendMessage({ type: 'state-report', token: msg.token, active: currentActive() })
            .catch(() => {});
          sendResponse({ active: currentActive() });
          break;
        case 'set-active':
          if (engine) {
            engine.setActive(msg.active);
            sendResponse({ active: engine.active });
          } else {
            pendingActive = msg.active;
            sendResponse({ active: msg.active });
          }
          break;
        case 'retry':
          if (engine) engine.retryFailed();
          else pendingRetry = true;
          sendResponse(currentStatus());
          break;
        case 'get-state':
          sendResponse({ ...currentStatus(), host: location.hostname });
          break;
        case 'settings-changed':
          void loadSettings()
            .then((s) => {
              settings = s;
              if (engine) {
                engine.updateSettings(s);
                syncFloating(s.floating);
              }
              sendResponse({ ok: true });
            })
            .catch((error) => {
              sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
            });
          return true;
      }
    });

    settings = await loadSettings();
    await hydrateCache();
    const live = new Engine(settings);
    engine = live;

    const reportState = () => {
      if (window.top !== window) return;
      void browser.runtime.sendMessage({ type: 'state-changed', active: live.active }).catch(() => {});
    };
    let reportedActive = live.active;
    live.onStatus = () => {
      floating?.sync();
      if (live.active === reportedActive) return;
      reportedActive = live.active;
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
      if (live.active || !settings) return;
      const host = location.hostname;
      const auto = settings.autoSites[host] ?? settings.auto;
      if (!auto) return;
      const pl = pageLang();
      // In auto mode skip whole pages already in the target language; manual toggle is unrestricted
      if (!pl || pl !== langFamily(settings.targetLang)) live.start();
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
      live.destroy();
    });

    if (pendingActive !== null) {
      const active = pendingActive;
      pendingActive = null;
      live.setActive(active);
    } else {
      tryAutoStart();
    }
    if (pendingRetry) {
      pendingRetry = false;
      live.retryFailed();
    }
  },
});
