// Unit checks for route normalization and engine lifecycle/settings updates.
import { createSuite } from './helpers.ts';
import { installChromeStorage } from './fake-storage.ts';
import { setupDom, resetBody, patchDomPurify } from './dom.ts';
import type { Settings } from '../src/lib/settings.ts';

installChromeStorage();
const { document, window } = setupDom('<!doctype html><html><head></head><body></body></html>', 'https://example.com/page');
await patchDomPurify();
const flags = globalThis as unknown as { __ILT_BUILTIN_RULES__: boolean; __ILT_RULES_OFF__: number[] };
flags.__ILT_BUILTIN_RULES__ = true;
flags.__ILT_RULES_OFF__ = [];
const { Engine, routeKey } = await import('../src/core/engine.ts');

const { check, eq, deepEq, finish } = createSuite('engine');

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    targetLang: 'zh-CN',
    service: 'google',
    auto: false,
    autoSites: {},
    openai: { baseUrl: 'https://api.test/v1', apiKey: 'k', model: 'm' },
    style: 'none',
    pending: 'skeleton',
    floating: false,
    customRules: [],
    ...overrides,
  };
}

// routeKey
eq('routeKey keeps plain URLs', routeKey('https://example.com/page'), 'https://example.com/page');
eq('routeKey strips in-page hash fragments', routeKey('https://example.com/page#section'), 'https://example.com/page');
eq('routeKey strips hashes with query-like content', routeKey('https://example.com/page#a?b=1'), 'https://example.com/page');
eq('routeKey preserves HashRouter routes', routeKey('https://example.com/#/settings'), 'https://example.com/#/settings');
eq('routeKey preserves hashbang routes', routeKey('https://example.com/app#!/inbox/1'), 'https://example.com/app#!/inbox/1');
eq('routeKey preserves router query strings inside hash', routeKey('https://example.com/#/path?x=1'), 'https://example.com/#/path?x=1');
eq('routeKey strips a bare hash', routeKey('https://example.com/#'), 'https://example.com/');
eq('routeKey strips a non-route hash word', routeKey('https://example.com/page#comments'), 'https://example.com/page');
eq('routeKey preserves query before a fragment', routeKey('https://example.com/search?q=a#top'), 'https://example.com/search?q=a');
eq('routeKey strips an empty router slash', routeKey('https://example.com/#/'), 'https://example.com/');

// Basic constructor and inactive state
{
  resetBody(document, '');
  const engine = new Engine(makeSettings());
  check('engine starts inactive', !engine.active);
  deepEq('engine initial status is idle and not active', engine.status(), {
    active: false,
    busy: false,
    failed: 0,
    error: '',
    errorRetryable: true,
  });
  eq('engine selects google service by default', engine.service.id, 'google');
  deepEq('engine effective rule is empty for an unregistered site', engine.rule, { only: [], ignore: [], block: [], inline: [], keep: [], css: '' });
  check('engine base selectors start empty', engine.base.ignoreSel === '' && engine.base.blockSel === '');

  // updateSettings while inactive updates settings/rule without emitting status.
  const custom = makeSettings({
    targetLang: 'ja',
    service: 'edge',
    style: 'highlight',
    customRules: [{ matches: ['*://example.com/*'], ignore: ['.ad', 'nav'], keep: ['.code'] }],
  });
  engine.updateSettings(custom);
  eq('inactive updateSettings stores target language', engine.settings.targetLang, 'ja');
  eq('inactive updateSettings switches service', engine.service.id, 'edge');
  check('inactive updateSettings matches custom rule selectors', engine.rule.ignore.join(',') === '.ad,nav' && engine.base.ignoreSel.includes('.ad') && engine.base.keepSel === '.code');
  eq('inactive updateSettings does not activate engine', engine.active, false);
  engine.destroy();
}
{
  // Custom rules re-match on update and invalid selector still runs through joinSelectors.
  resetBody(document, '');
  const engine = new Engine(makeSettings({ customRules: [{ matches: ['*://example.com/*'], ignore: ['div['], block: ['.tweet'] }] }));
  check('engine joins valid rule selectors safely', engine.base.blockSel === '.tweet');
  eq('engine drops invalid custom selector', engine.base.ignoreSel, '');
  engine.destroy();
}

// Lifecycle: start, stop, destroy
{
  resetBody(document, '<p>Already text</p>');
  document.body.innerHTML = '';
  const engine = new Engine(makeSettings());
  const statuses: { active: boolean; busy: boolean }[] = [];
  engine.onStatus = (s) => statuses.push({ active: s.active, busy: s.busy });
  engine.setActive(true);
  check('setActive(true) starts engine', engine.active);
  eq('start emits an active status', statuses[0]?.active, true);
  const sheets = document.adoptedStyleSheets.length;
  check('start injects base stylesheet into document', sheets >= 1 || document.head.querySelector('style[data-ilt-style]') !== null);
  engine.stop();
  check('stop deactivates engine', !engine.active);
  eq('stop emits inactive status', statuses[statuses.length - 1]?.active, false);

  engine.start();
  check('engine can restart after stop', engine.active);
  engine.destroy();
  check('destroy deactivates active engine', !engine.active);
  engine.start();
  check('destroyed engine refuses to start again', !engine.active);
  engine.destroy();
  check('destroy is idempotent', !engine.active);
}

// Active settings updates: style-only restyle vs retranslate restart
{
  resetBody(document, '<p>Keep DOM untouched</p>');
  const engine = new Engine(makeSettings());
  const statuses: boolean[] = [];
  engine.onStatus = (s) => statuses.push(s.active);
  engine.start();
  const startCountAfterStart = statuses.length;
  const beforeRules = JSON.stringify(engine.rule);
  const beforeService = engine.service;
  engine.updateSettings(makeSettings({ style: 'wavy' }));
  eq('style-only update keeps engine active', engine.active, true);
  eq('style-only update does not restart engine', statuses.length, startCountAfterStart);
  eq('style-only update keeps service instance', engine.service, beforeService);
  eq('style-only update keeps rule', JSON.stringify(engine.rule), beforeRules);
  eq('style-only update stores style', engine.settings.style, 'wavy');

  engine.updateSettings(makeSettings({ targetLang: 'fr', style: 'wavy' }));
  eq('target language update restarts active engine', engine.active, true);
  check('target language restart emits stop/start statuses', statuses.length >= startCountAfterStart + 2 && statuses[statuses.length - 1] === true);
  eq('target language update stores new language', engine.settings.targetLang, 'fr');
  eq('target language update keeps shared google service', engine.service.id, 'google');

  engine.updateSettings(makeSettings({ customRules: [{ matches: ['*://example.com/*'], ignore: ['.new'] }] }));
  eq('rule update keeps engine active after restart', engine.active, true);
  eq('rule update applies new rule', engine.rule.ignore.join(','), '.new');

  engine.updateSettings(makeSettings({ service: 'openai', openai: { baseUrl: 'https://api.test//', apiKey: 'key', model: 'gpt' } }));
  eq('service switch recreates openai service', engine.service.id, 'openai:https://api.test:gpt');

  engine.stop();
  eq('stop emits inactive status after updates', statuses[statuses.length - 1], false);
  engine.destroy();
  void window;
}

finish();
