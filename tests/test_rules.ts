// Unit checks for site rule globs, rule merging, selector joining, and built-in rule toggles.
import { createSuite, freshImport } from './helpers.ts';
import { setupDom } from './dom.ts';
import { globToRegExp, joinSelectors, matchRules, type SiteRule } from '../src/lib/rules.ts';

setupDom('<!doctype html><html><head></head><body></body></html>');
const { check, eq, deepEq, finish } = createSuite('rules');

// globToRegExp
{
  const re = globToRegExp('*://*.wikipedia.org/*');
  check('glob matches a subdomain URL', re.test('https://en.wikipedia.org/wiki/Test'));
  check('glob matches HTTP as well as HTTPS', re.test('http://fr.wikipedia.org/wiki/Accueil'));
  check('glob is case-insensitive', re.test('HTTPS://EN.WIKIPEDIA.ORG/WIKI/TEST'));
  check('glob does not match a bare domain without subdomain', !re.test('https://wikipedia.org/wiki/Test'));
  check('glob does not match another site', !re.test('https://example.org/wiki/Test'));
  check('a literal glob is anchored at both ends', !globToRegExp('https://a.com/x').test('prefix https://a.com/x') && !globToRegExp('https://a.com/x').test('https://a.com/xy'));
}
{
  const literal = 'https://a.test/p?x=1&y=(2)[3]+{4}';
  const re = globToRegExp(literal);
  check('glob escapes regex metacharacters', re.test(literal));
  check('glob does not treat ? as a regex quantifier', !re.test('https://a.test/pXx=1&y=(2)[3]+{4}'));
  check('glob escapes dots', !globToRegExp('https://a.test').test('https://aXtest'));
  check('glob escapes parentheses and brackets literally', !globToRegExp('a(b)[c]').test('a(b)c') && globToRegExp('a(b)[c]').test('a(b)[c]'));
}
{
  const a = globToRegExp('https://cache.test/*');
  const b = globToRegExp('https://cache.test/*');
  check('globToRegExp caches compiled regexes per glob', a === b);
  check('different globs compile separately', a !== globToRegExp('https://cache.test/a*'));
  eq('empty glob matches only an empty string', globToRegExp('').test(''), true);
  check('empty glob rejects non-empty text', !globToRegExp('').test('x'));
  check('star matches arbitrary text including empty', globToRegExp('a*b').test('ab') && globToRegExp('a*b').test('a123b'));
}

// matchRules
{
  const empty = { only: [], ignore: [], block: [], inline: [], keep: [], css: '' };
  deepEq('matchRules with no rules returns empty effective rule', matchRules('https://a.com/x', []), empty);
  deepEq('matchRules with only non-matching rules returns empty effective rule', matchRules('https://a.com/x', [{ matches: ['*://b.com/*'], ignore: ['#x'] }]), empty);
  deepEq('matchRules ignores malformed rules without matches', matchRules('https://a.com/x', [{} as SiteRule, { matches: [] } as SiteRule]), empty);
}
{
  const rules: SiteRule[] = [
    { matches: ['*://a.com/*'], only: ['.a'], ignore: ['#one'], block: ['b1'], inline: ['i1'], keep: ['k1'], css: '.c1{}' },
    { matches: ['*://a.com/*', '*://other.com/*'], only: [], ignore: ['#two'], css: '.c2{}' },
    { matches: ['*://a.com/*'], only: ['.b'], block: ['b2'], css: '' },
    { matches: ['*://b.com/*'], only: ['.other'], ignore: ['#never'], css: '.other{}' },
    { matches: ['*://a.com/*'], inline: ['i2'], keep: ['k2'], css: '.c3{}' },
  ];
  const merged = matchRules('https://a.com/page', rules);
  deepEq('matchRules applies only arrays in order with empty list clearing', merged.only, ['.b']);
  deepEq('matchRules appends ignore from matching rules in order', merged.ignore, ['#one', '#two']);
  deepEq('matchRules appends block selectors', merged.block, ['b1', 'b2']);
  deepEq('matchRules appends inline selectors', merged.inline, ['i1', 'i2']);
  deepEq('matchRules appends keep selectors', merged.keep, ['k1', 'k2']);
  eq('matchRules concatenates non-empty CSS with newlines', merged.css, '.c1{}\n.c2{}\n.c3{}\n');

  const caseMerged = matchRules('HTTPS://A.COM/PAGE', rules);
  deepEq('matchRules matches URLs case-insensitively', caseMerged.keep, ['k1', 'k2']);
  const other = matchRules('https://other.com/x', rules);
  deepEq('matchRules matches any glob in a rule matches list', other.ignore, ['#two']);
  eq('matchRules only appends CSS from matching rules', other.css, '.c2{}\n');
  const unmatched = matchRules('https://nomatch.test/x', rules);
  deepEq('matchRules ignores rules not matching the URL', unmatched, emptyEffective());
}
function emptyEffective() {
  return { only: [], ignore: [], block: [], inline: [], keep: [], css: '' };
}
{
  // Undefined optional fields are skipped; only clears only for rules that explicitly set it.
  const rules: SiteRule[] = [
    { matches: ['*://a.com/*'], only: ['.first'], ignore: ['#i1'] },
    { matches: ['*://a.com/*'], only: [] },
    { matches: ['*://a.com/*'], only: ['.third'] },
    { matches: ['*://a.com/*'], only: undefined, css: '.none' },
  ];
  const merged = matchRules('https://a.com/', rules);
  deepEq('matchRules later non-empty only arrays append after an empty clears', merged.only, ['.third']);
  deepEq('matchRules keeps ignore when later rules omit it', merged.ignore, ['#i1']);
  eq('matchRules ignores empty css strings', merged.css, '.none\n');
}
{
  const rules: SiteRule[] = [
    { matches: ['*://a.com/*'], ignore: ['#1', '#2'] },
    { matches: ['*://a.com/*'], ignore: ['#2', '#3'] },
  ];
  const merged = matchRules('https://a.com/', rules);
  deepEq('matchRules preserves duplicates and order when appending selectors', merged.ignore, ['#1', '#2', '#2', '#3']);
}

// joinSelectors
{
  eq(
    'joinSelectors trims and joins valid selectors',
    joinSelectors([' div ', '', '   ', 'span.hero', '[data-x="1"]']),
    'div,span.hero,[data-x="1"]',
  );
  eq('joinSelectors preserves duplicates and order', joinSelectors(['a', 'b', 'a']), 'a,b,a');
  eq('joinSelectors returns empty string for empty input', joinSelectors([]), '');
  eq('joinSelectors drops invalid selectors', joinSelectors(['div', 'div[', 'span', '>', 'p']), 'div,span,p');
  eq('joinSelectors returns empty string when every selector is invalid', joinSelectors(['div[', '[', ':::']), '');
}

// Built-in rules
type BuiltinModule = { BUILTIN_RULES: SiteRule[] };
const flags = globalThis as unknown as { __ILT_BUILTIN_RULES__: boolean; __ILT_RULES_OFF__: number[] };
{
  flags.__ILT_BUILTIN_RULES__ = true;
  flags.__ILT_RULES_OFF__ = [];
  const { BUILTIN_RULES } = await freshImport<BuiltinModule>('../src/rules/builtin.ts?all');
  check('built-in rules are enabled by default', BUILTIN_RULES.length >= 15, `count=${BUILTIN_RULES.length}`);
  check(
    'every built-in rule has non-empty match patterns',
    BUILTIN_RULES.every((r) => Array.isArray(r.matches) && r.matches.length > 0 && r.matches.every((m) => m.length > 0)),
  );
  check(
    'every built-in rule only contains selector arrays when present',
    BUILTIN_RULES.every(
      (r) =>
        (!r.only || Array.isArray(r.only)) &&
        (!r.ignore || Array.isArray(r.ignore)) &&
        (!r.block || Array.isArray(r.block)) &&
        (!r.inline || Array.isArray(r.inline)) &&
        (!r.keep || Array.isArray(r.keep)),
    ),
  );

  const wiki = matchRules('https://en.wikipedia.org/wiki/Test', BUILTIN_RULES);
  check('wikipedia rule ignores references and edit sections', wiki.ignore.includes('.reference') && wiki.ignore.includes('.mw-editsection'));
  const github = matchRules('https://github.com/org/repo', BUILTIN_RULES);
  check('github rule ignores navigation and keeps code links', github.ignore.includes('nav') && github.keep.includes('a:has(code)'));
  const hn = matchRules('https://news.ycombinator.com/item?id=1', BUILTIN_RULES);
  check('hacker news rule includes inline chrome and keeps hnname', hn.inline.includes('.pagetop') && hn.keep.includes('.hnname'));
  const x = matchRules('https://x.com/home', BUILTIN_RULES);
  check('x rule forces tweet text to block', x.block.includes('[data-testid="tweetText"]'));
  const yt = matchRules('https://www.youtube.com/watch?v=1', BUILTIN_RULES);
  check('youtube rule forces comment content to block', yt.block.includes('#content-text'));
  const mdn = matchRules('https://developer.mozilla.org/en-US/docs/Web', BUILTIN_RULES);
  check('mdn rule injects CSS patch', mdn.css.includes('nav.navigation'));
  const react = matchRules('https://react.dev/learn', BUILTIN_RULES);
  check('react rule injects unclamp height CSS', react.css.includes('height:unset'));
  const noMatch = matchRules('https://example.invalid/page', BUILTIN_RULES);
  deepEq('unregistered sites get no built-in rule tweaks', noMatch, emptyEffective());
}
{
  flags.__ILT_BUILTIN_RULES__ = true;
  flags.__ILT_RULES_OFF__ = [0, 16];
  const { BUILTIN_RULES } = await freshImport<BuiltinModule>('../src/rules/builtin.ts?off');
  check('ILT_RULES_OFF removes selected rules by index', BUILTIN_RULES.length === 15, `count=${BUILTIN_RULES.length}`);
  const wiki = matchRules('https://en.wikipedia.org/wiki/Test', BUILTIN_RULES);
  deepEq('disabled built-in rules no longer apply', wiki, emptyEffective());
  const github = matchRules('https://github.com/org/repo', BUILTIN_RULES);
  check('remaining built-in rules still apply after disabling others', github.ignore.includes('nav'));
  const react = matchRules('https://react.dev/learn', BUILTIN_RULES);
  deepEq('disabled last rule no longer injects its CSS', react, emptyEffective());
}
{
  flags.__ILT_BUILTIN_RULES__ = false;
  flags.__ILT_RULES_OFF__ = [];
  const { BUILTIN_RULES } = await freshImport<BuiltinModule>('../src/rules/builtin.ts?none');
  deepEq('ILT_BUILTIN_RULES=false disables every built-in rule', BUILTIN_RULES, []);
}

finish();
