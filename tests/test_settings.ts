// Unit checks for default settings, storage-backed loading and partial saves.
import { createSuite } from './helpers.ts';
import { installChromeStorage } from './fake-storage.ts';
import type { Settings } from '../src/lib/settings.ts';
import type { SiteRule } from '../src/lib/rules.ts';

const storage = installChromeStorage();
const settings = await import('../src/lib/settings.ts');
const { DEFAULT_SETTINGS, STYLE_IDS, loadSettings, saveSettings } = settings;

const { check, eq, deepEq, finish } = createSuite('settings');

// Defaults and style catalogue
eq('STYLE_IDS has all 17 themes', STYLE_IDS.length, 17);
eq('STYLE_IDS entries are unique', new Set(STYLE_IDS).size, STYLE_IDS.length);
check('STYLE_IDS includes none and every theme used by tests', STYLE_IDS.includes('none') && STYLE_IDS.includes('underline') && STYLE_IDS.includes('mask'));
deepEq('DEFAULT_SETTINGS has the expected defaults', DEFAULT_SETTINGS, {
  targetLang: 'zh-CN',
  service: 'google',
  auto: false,
  autoSites: {},
  openai: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' },
  style: 'none',
  pending: 'skeleton',
  floating: true,
  customRules: [],
});

// loadSettings
{
  const loaded = await loadSettings();
  deepEq('loadSettings returns defaults when storage is empty', loaded, DEFAULT_SETTINGS);
  check('loadSettings clones nested openai defaults', loaded.openai !== DEFAULT_SETTINGS.openai);
  check('loadSettings clones autoSites defaults', loaded.autoSites !== DEFAULT_SETTINGS.autoSites);
  loaded.openai.apiKey = 'mutated';
  loaded.autoSites['x.com'] = true;
  eq('mutating loaded openai does not leak into defaults', DEFAULT_SETTINGS.openai.apiKey, '');
  eq('mutating loaded autoSites does not leak into defaults', 'x.com' in DEFAULT_SETTINGS.autoSites, false);
}
{
  storage.data.settings = {
    targetLang: 'ja',
    service: 'openai',
    auto: true,
    autoSites: { 'news.example': false },
    openai: { apiKey: 'secret-key' },
    style: 'wavy',
    pending: 'ring',
    floating: false,
    customRules: 'not-an-array',
  };
  const loaded = await loadSettings();
  eq('loadSettings keeps stored targetLang', loaded.targetLang, 'ja');
  eq('loadSettings keeps stored service', loaded.service, 'openai');
  eq('loadSettings keeps stored auto flag', loaded.auto, true);
  deepEq('loadSettings keeps stored autoSites', loaded.autoSites, { 'news.example': false });
  deepEq('loadSettings merges partial stored openai with defaults', loaded.openai, {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'secret-key',
    model: 'gpt-4o-mini',
  });
  eq('loadSettings keeps stored style', loaded.style, 'wavy');
  eq('loadSettings keeps stored pending style', loaded.pending, 'ring');
  eq('loadSettings keeps stored floating flag', loaded.floating, false);
  deepEq('loadSettings replaces malformed customRules with empty array', loaded.customRules, []);
}
{
  storage.data.settings = {
    targetLang: 'zh-TW',
    openai: { baseUrl: 'https://proxy.test/v1', apiKey: 'k', model: 'm' },
    autoSites: {},
    customRules: [{ matches: ['*://example.com/*'], ignore: ['.ad'] }],
  };
  const loaded = await loadSettings();
  eq('loadSettings preserves valid customRules', loaded.customRules.length, 1);
  eq('loadSettings preserves custom rule match glob', loaded.customRules[0]?.matches[0], '*://example.com/*');
  eq('loadSettings falls back to defaults for absent fields', loaded.style, DEFAULT_SETTINGS.style);
  eq('loadSettings uses complete stored openai config', loaded.openai.baseUrl, 'https://proxy.test/v1');
}

// saveSettings
{
  const rule: SiteRule = { matches: ['*://site.test/*'], ignore: ['.sidebar'] };
  const initial: Settings = {
    ...DEFAULT_SETTINGS,
    targetLang: 'fr',
    auto: true,
    autoSites: { 'site.test': true },
    openai: { baseUrl: 'https://custom.test/v1', apiKey: 'old-key', model: 'old-model' },
    customRules: [rule],
  };
  await settings.settingsItem.setValue(initial);

  const saved = await saveSettings({
    style: 'highlight',
    pending: 'ring',
    openai: { apiKey: 'new-key' } as unknown as Settings['openai'],
  });
  eq('saveSettings applies patched style', saved.style, 'highlight');
  eq('saveSettings applies patched pending style', saved.pending, 'ring');
  eq('saveSettings merges partial nested openai updates', saved.openai.apiKey, 'new-key');
  eq('saveSettings preserves unpatched openai baseUrl', saved.openai.baseUrl, 'https://custom.test/v1');
  eq('saveSettings preserves unpatched openai model', saved.openai.model, 'old-model');
  eq('saveSettings preserves unpatched targetLang', saved.targetLang, 'fr');
  eq('saveSettings preserves unpatched auto', saved.auto, true);
  eq('saveSettings preserves unpatched autoSites entry', saved.autoSites['site.test'], true);
  eq('saveSettings preserves unpatched customRules', saved.customRules[0]?.matches[0], '*://site.test/*');
  deepEq('saveSettings persists the merged settings to storage', storage.data.settings, saved);

  const reloaded = await loadSettings();
  deepEq('loadSettings reads back saved settings', reloaded, saved);

  const second = await saveSettings({ targetLang: 'de' });
  eq('second save keeps style from previous save', second.style, 'highlight');
  eq('second save keeps openai key from previous save', second.openai.apiKey, 'new-key');
  eq('second save applies new targetLang', second.targetLang, 'de');
  eq('second save persists updated targetLang', (storage.data.settings as Settings).targetLang, 'de');

  await settings.saveSettings({ customRules: [] });
  eq('saveSettings can clear customRules', (await loadSettings()).customRules.length, 0);
  eq('saveSettings returns settings with cleared customRules', (await saveSettings({ floating: false })).customRules.length, 0);
}

finish();
