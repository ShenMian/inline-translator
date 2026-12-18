// English-content sites used for the translation comparison run.
export const SITES = [
  ['wikipedia', 'https://en.wikipedia.org/wiki/Machine_translation'],
  ['mdn', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Introduction'],
  ['python-docs', 'https://docs.python.org/3/tutorial/introduction.html'],
  ['react-docs', 'https://react.dev/learn'],
  ['github-readme', 'https://github.com/wxt-dev/wxt'],
  ['stackoverflow', 'https://stackoverflow.com/questions/11227809/why-is-processing-a-sorted-array-faster-than-processing-an-unsorted-array'],
  ['hackernews', 'https://news.ycombinator.com/'],
  ['bbc-news', 'https://www.bbc.com/news'],
  ['guardian', 'https://www.theguardian.com/international'],
  ['nytimes', 'https://www.nytimes.com/'],
  ['devto', 'https://dev.to/'],
  ['arstechnica', 'https://arstechnica.com/'],
  ['theverge', 'https://www.theverge.com/'],
  ['w3schools', 'https://www.w3schools.com/html/default.asp'],
  ['tailwind-docs', 'https://tailwindcss.com/docs/installation'],
  ['nodejs', 'https://nodejs.org/en'],
  ['npm-react', 'https://www.npmjs.com/package/react'],
  ['man-ls', 'https://man7.org/linux/man-pages/man1/ls.1.html'],
  ['lwn', 'https://lwn.net/'],
  ['old-reddit', 'https://old.reddit.com/r/programming/'],
  ['imdb', 'https://www.imdb.com/title/tt0133093/'],
  ['apple', 'https://www.apple.com/'],
  ['microsoft', 'https://www.microsoft.com/en-us/'],
  ['amazon', 'https://www.amazon.com/dp/B0BSHF7WHW'],
];

export const FAIR_SITES = ['wikipedia', 'stackoverflow', 'theverge', 'amazon'];

/** Filter SITES by a comma-separated list of names, preserving order. */
export function pickSites(names) {
  if (!names) return SITES;
  const wanted = new Set(names.split(',').map((s) => s.trim()).filter(Boolean));
  return SITES.filter(([name]) => wanted.has(name));
}
