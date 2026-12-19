/** Tiny assertion helper shared by the plain-Node unit test scripts. */
export interface Suite {
  check(name: string, condition: boolean, detail?: string): void;
  eq<T>(name: string, actual: T, expected: T): void;
  deepEq(name: string, actual: unknown, expected: unknown): void;
  finish(): void;
}

function show(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function createSuite(label: string): Suite {
  let pass = 0;
  let fail = 0;
  const failures: string[] = [];

  const check = (name: string, condition: boolean, detail = ''): void => {
    if (condition) {
      pass++;
      console.log(`PASS  ${name}${detail ? `  ${detail}` : ''}`);
    } else {
      fail++;
      failures.push(name);
      console.log(`FAIL  ${name}${detail ? `  ${detail}` : ''}`);
    }
  };

  return {
    check,
    eq(name, actual, expected) {
      check(name, Object.is(actual, expected), Object.is(actual, expected) ? '' : `expected ${show(expected)}, got ${show(actual)}`);
    },
    deepEq(name, actual, expected) {
      const a = JSON.stringify(actual);
      const b = JSON.stringify(expected);
      check(name, a === b, a === b ? '' : `expected ${b}, got ${a}`);
    },
    finish() {
      console.log(`\n${pass}/${pass + fail} passed`);
      if (fail) {
        throw new Error(`${fail} ${label} check${fail === 1 ? '' : 's'} failed: ${failures.join(', ')}`);
      }
    },
  };
}

export async function expectRejects(
  promise: Promise<unknown>,
): Promise<{ error: unknown; isError: boolean }> {
  try {
    await promise;
    return { error: new Error('promise resolved unexpectedly'), isError: false };
  } catch (error) {
    return { error, isError: true };
  }
}

export function freshImport<T = Record<string, any>>(specifier: string): Promise<T> {
  return import(/* @vite-ignore */ specifier) as Promise<T>;
}

export async function drainMicrotasks(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}
