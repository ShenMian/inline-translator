// Unit checks for browser-messaging helpers and shortcut helpers with a mock extension runtime.
import { createSuite, drainMicrotasks, expectRejects } from './helpers.ts';

const { check, eq, deepEq, finish } = createSuite('lib-extra');

type Listener = (...args: any[]) => any;
const sent: any[] = [];
const runtime = {
  id: 'inline-translator-test',
  sendMessage: async (message: any): Promise<any> => {
    sent.push(message);
    return { ok: true, status: 200, body: 'ok' };
  },
};
const commands = { getAll: async (): Promise<{ name?: string; shortcut?: string }[]> => [] };
const tabs = { create: async (_opts: { url?: string }): Promise<unknown> => undefined };
const browserMock = { runtime, commands, tabs };
(globalThis as unknown as { browser: unknown }).browser = browserMock;

const messaging = await import('../src/lib/messaging.ts');
const shortcut = await import('../src/lib/shortcut.ts');

// requestToggle
{
  sent.length = 0;
  runtime.sendMessage = async (message: any) => {
    sent.push(message);
    return { ok: true };
  };
  const res = await messaging.requestToggle(42);
  deepEq('requestToggle returns an ok response', res, { ok: true });
  deepEq('requestToggle sends toggle-tab message with tab id', sent[0], { type: 'toggle-tab', tabId: 42 });
}
{
  sent.length = 0;
  runtime.sendMessage = async (message: any) => {
    sent.push(message);
    return { ok: false, error: 'not supported' };
  };
  const res = await messaging.requestToggle();
  deepEq('requestToggle forwards error responses', res, { ok: false, error: 'not supported' });
  check('requestToggle supports omitted tab id', sent[0]?.type === 'toggle-tab' && sent[0]?.tabId === undefined);
}
{
  runtime.sendMessage = async () => undefined;
  const res = await messaging.requestToggle(7);
  check(
    'requestToggle reports missing background response',
    res.ok === false && res.error.includes('background is not responding') && res.error.includes('Reload the extension'),
    JSON.stringify(res),
  );
}
{
  runtime.sendMessage = async () => ({ ok: 'yes' });
  const res = await messaging.requestToggle(7);
  check('requestToggle rejects non-boolean ok responses', res.ok === false && res.error.includes('not responding'), JSON.stringify(res));
}
{
  runtime.sendMessage = async () => {
    throw new Error('disconnected port');
  };
  const { error, isError } = await expectRejects(messaging.requestToggle(1));
  check('requestToggle propagates runtime send failures', isError && error instanceof Error && error.message === 'disconnected port');
}

// proxyFetch
{
  sent.length = 0;
  runtime.sendMessage = async (message: any) => {
    sent.push(message);
    if (message.type === 'proxy-fetch') return { ok: true, status: 201, body: 'body-text' };
    return undefined;
  };
  const res = await messaging.proxyFetch(
    { url: 'https://api.test/data', method: 'POST', headers: { 'X-Test': '1' }, body: 'payload' },
  );
  deepEq('proxyFetch returns the background response', res, { ok: true, status: 201, body: 'body-text' });
  const msg = sent[0]!;
  eq('proxyFetch sends proxy-fetch message', msg.type, 'proxy-fetch');
  eq('proxyFetch forwards URL', msg.url, 'https://api.test/data');
  eq('proxyFetch forwards method', msg.method, 'POST');
  eq('proxyFetch forwards headers', msg.headers?.['X-Test'], '1');
  eq('proxyFetch forwards body', msg.body, 'payload');
  check('proxyFetch assigns a non-empty request id', typeof msg.id === 'string' && msg.id.length > 0);

  sent.length = 0;
  await messaging.proxyFetch({ url: 'https://api.test/other' });
  check('proxyFetch generates a fresh id per request', sent[0]?.id !== msg.id);
}
{
  sent.length = 0;
  const controller = new AbortController();
  controller.abort();
  const res = await messaging.proxyFetch({ url: 'https://api.test/x' }, controller.signal);
  deepEq('proxyFetch short-circuits an already aborted signal', res, { ok: false, status: 0, body: '', error: 'aborted' });
  eq('proxyFetch aborted before send does not message background', sent.length, 0);
}
{
  sent.length = 0;
  let resolveFetch!: (value: unknown) => void;
  runtime.sendMessage = (message: any) => {
    sent.push(message);
    if (message.type === 'proxy-fetch') {
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    }
    return Promise.resolve(undefined);
  };
  const controller = new AbortController();
  const promise = messaging.proxyFetch({ url: 'https://api.test/slow' }, controller.signal);
  await drainMicrotasks();
  eq('proxyFetch starts one background request', sent.length, 1);
  const requestId = sent[0]?.id;
  controller.abort();
  await drainMicrotasks();
  eq('aborting the signal sends proxy-abort with the same id', sent[1]?.id, requestId);
  eq('abort message uses proxy-abort type', sent[1]?.type, 'proxy-abort');
  resolveFetch({ ok: true, status: 200, body: 'late' });
  const res = await promise;
  deepEq('proxyFetch resolves with late response after abort message', res, { ok: true, status: 200, body: 'late' });
  controller.abort();
  await drainMicrotasks();
  eq('abort listener is removed after request settles', sent.length, 2);
}
{
  runtime.sendMessage = async () => undefined;
  const res = await messaging.proxyFetch({ url: 'https://api.test/none' });
  deepEq('proxyFetch reports missing background response', res, {
    ok: false,
    status: 0,
    body: '',
    error: 'Inline Translator background is not responding.',
  });
  runtime.sendMessage = async () => ({ ok: 'yes' });
  const badShape = await messaging.proxyFetch({ url: 'https://api.test/bad' });
  deepEq('proxyFetch rejects a non-boolean ok payload', badShape, {
    ok: false,
    status: 0,
    body: '',
    error: 'Inline Translator background is not responding.',
  });
  runtime.sendMessage = async () => {
    throw new Error('port closed');
  };
  const failed = await messaging.proxyFetch({ url: 'https://api.test/reject' });
  check(
    'proxyFetch catches runtime failures as error responses',
    failed.ok === false && failed.status === 0 && failed.body === '' && (failed.error ?? '').includes('port closed'),
    JSON.stringify(failed),
  );
}

// Shortcut helpers
eq('TOGGLE_COMMAND is the manifest command name', shortcut.TOGGLE_COMMAND, 'toggle-translate');
{
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 Firefox/120.0' }, configurable: true });
  eq('shortcutsPageUrl returns about:addons for Firefox', shortcut.shortcutsPageUrl(), 'about:addons');
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 Chrome/120.0 Safari/537.36' }, configurable: true });
  eq('shortcutsPageUrl returns chrome://extensions/shortcuts for Chromium', shortcut.shortcutsPageUrl(), 'chrome://extensions/shortcuts');
  if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
}
{
  runtime.sendMessage = async (message: any) => {
    sent.push(message);
    return { ok: true, status: 200, body: 'ok' };
  };
  commands.getAll = async () => [
    { name: 'another-command', shortcut: 'Ctrl+B' },
    { name: shortcut.TOGGLE_COMMAND, shortcut: 'Alt+A' },
  ];
  eq('getToggleShortcut finds the binding for TOGGLE_COMMAND', await shortcut.getToggleShortcut(), 'Alt+A');

  commands.getAll = async () => [{ name: shortcut.TOGGLE_COMMAND }];
  eq('getToggleShortcut returns empty when shortcut unbound', await shortcut.getToggleShortcut(), '');
  commands.getAll = async () => [{ name: 'other', shortcut: 'Ctrl+B' }];
  eq('getToggleShortcut returns empty when command missing', await shortcut.getToggleShortcut(), '');
  commands.getAll = async () => {
    throw new Error('commands unavailable');
  };
  eq('getToggleShortcut swallows commands API failures', await shortcut.getToggleShortcut(), '');
}
{
  const created: { url?: string }[] = [];
  tabs.create = async (opts: { url?: string }) => {
    created.push(opts);
    return { id: 1 };
  };
  await shortcut.openShortcutsPage();
  eq('openShortcutsPage creates one tab', created.length, 1);
  eq('openShortcutsPage opens the current browser shortcut page URL', created[0]?.url, shortcut.shortcutsPageUrl());

  tabs.create = async () => {
    throw new Error('refused');
  };
  let rejected = false;
  try {
    await shortcut.openShortcutsPage();
  } catch {
    rejected = true;
  }
  check('openShortcutsPage swallows tabs.create refusals', !rejected);
}

finish();
