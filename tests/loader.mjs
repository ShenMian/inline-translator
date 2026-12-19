// Resolve WXT-style extensionless relative imports when running source files directly in Node.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[cm]?[jt]sx?(\?.*)?$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const [path, query = ''] = specifier.split('?');
      for (const ext of ['.ts', '.tsx', '/index.ts']) {
        try {
          return nextResolve(`${path}${ext}${query ? `?${query}` : ''}`, context);
        } catch {
          /* try the next candidate */
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
