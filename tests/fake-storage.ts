export interface StorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

type ChangeListener = (changes: Record<string, StorageChange>) => void;

function clone<T>(value: T): T {
  if (value === undefined) return value;
  return structuredClone(value);
}

/** Minimal chrome.storage.local stand-in that supports get/set/remove/clear and onChanged. */
export function installChromeStorage(initial: Record<string, unknown> = {}): {
  data: Record<string, unknown>;
  failGet: boolean;
  emit: (changes: Record<string, StorageChange>) => void;
} {
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(initial)) data[k] = clone(v);

  const state = { data, failGet: false };
  const listeners = new Set<ChangeListener>();

  const fire = (changes: Record<string, StorageChange>): void => {
    if (Object.keys(changes).length === 0) return;
    for (const listener of [...listeners]) listener(changes);
  };

  const emit = (changes: Record<string, StorageChange>): void => {
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue === undefined) delete data[key];
      else data[key] = clone(change.newValue);
    }
    fire(changes);
  };
  (state as { emit?: typeof emit }).emit = emit;

  const area = {
    async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
      if (state.failGet) throw new Error('storage unavailable');
      if (keys === undefined || keys === null) return clone(data);
      if (typeof keys === 'string') {
        return keys in data ? { [keys]: clone(data[keys]) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) if (key in data) out[key] = clone(data[key]);
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [key, fallback] of Object.entries(keys)) {
        out[key] = key in data ? clone(data[key]) : fallback;
      }
      return out;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      const changes: Record<string, StorageChange> = {};
      for (const [key, value] of Object.entries(items)) {
        const oldValue = key in data ? clone(data[key]) : undefined;
        const newValue = clone(value);
        data[key] = newValue;
        if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) changes[key] = { oldValue, newValue };
      }
      fire(changes);
    },
    async remove(keys: string | string[]): Promise<void> {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, StorageChange> = {};
      for (const key of list) {
        if (key in data) {
          changes[key] = { oldValue: clone(data[key]), newValue: undefined };
          delete data[key];
        }
      }
      fire(changes);
    },
    async clear(): Promise<void> {
      const changes: Record<string, StorageChange> = {};
      for (const [key, value] of Object.entries(data)) {
        changes[key] = { oldValue: clone(value), newValue: undefined };
      }
      for (const key of Object.keys(data)) delete data[key];
      fire(changes);
    },
    onChanged: {
      addListener(fn: ChangeListener): void {
        listeners.add(fn);
      },
      removeListener(fn: ChangeListener): void {
        listeners.delete(fn);
      },
    },
  };

  const chrome = { runtime: { id: 'inline-translator-test' }, storage: { local: area } };
  const g = globalThis as Record<string, unknown>;
  delete g.browser;
  g.chrome = chrome;
  return state as {
    data: Record<string, unknown>;
    failGet: boolean;
    emit: (changes: Record<string, StorageChange>) => void;
  };
}
