import type { SiteRule } from '../lib/rules';

declare const __ILT_BUILTIN_RULES__: boolean;
declare const __ILT_RULES_OFF__: number[];

/** Curated tweaks for high-traffic sites. The generic engine covers most sites; this only fixes edges.
 *  Build with ILT_BUILTIN_RULES=0 (all off) or ILT_RULES_OFF=1,4 (by index) to measure contributions. */
const ALL_RULES: SiteRule[] = [
  {
    matches: ['*://*.wikipedia.org/*', '*://*.wikimedia.org/*', '*://*.wiktionary.org/*'],
    ignore: ['.mw-editsection', '.reference', '.navbox', '.vertical-navbox', '.catlinks', '.mw-jump-link', '.sistersitebox', '.noprint', '.mwe-math-element'],
  },
  {
    matches: ['*://github.com/*', '*://*.github.com/*'],
    ignore: [
      'nav', '.Header', '.AppHeader', '.footer', '.blob-wrapper', '.highlight', '.js-blob-code',
      '.commit-tease', '.react-blob-print-hide', '[data-testid="code-cell"]', '.BorderGrid',
      '.react-directory-filename-column', '[id^="DndDescribedBy-"]', '[id^="DndLiveRegion-"]',
    ],
    keep: ['a:has(code)', '.markdown-body code'],
  },
  {
    matches: ['*://news.ycombinator.com/*'],
    ignore: ['.sitebit', '.subtext'],
    inline: ['.pagetop', '.yclinks'],
    keep: ['.hnname'],
  },
  {
    matches: ['*://x.com/*', '*://twitter.com/*', '*://mobile.x.com/*'],
    block: ['[data-testid="tweetText"]', '[data-testid="UserDescription"]'],
    ignore: ['nav', '[data-testid="sidebarColumn"]', '[data-testid="SideNav_AccountSwitcher_Button"]', '[aria-label="Trending"]', '[data-testid="videoPlayer"]'],
  },
  {
    matches: ['*://*.reddit.com/*', '*://reddit.com/*'],
    ignore: ['nav', 'shreddit-sidebar', '[slot="credit-bar"]', '.comment-count'],
  },
  {
    matches: ['*://*.youtube.com/*', '*://youtube.com/*'],
    ignore: ['#masthead-container', '#actions', '#menu', '#sponsor-button', 'ytd-watch-metadata #top-row', '.ytp-caption-window-container', '#player', '#guide', '#chips'],
    // Comment/description text: the attributed string is the prose unit, so translations stack
    // below it even for short replies instead of appending inline.
    block: ['#content-text'],
  },
  {
    matches: ['*://stackoverflow.com/*', '*://*.stackexchange.com/*', '*://serverfault.com/*', '*://superuser.com/*'],
    ignore: ['.s-btn', '.js-add-link', '.js-post-menu', '#sidebar', '.s-navigation', '.js-vote-count', '.relativetime'],
  },
  {
    matches: ['*://developer.mozilla.org/*'],
    ignore: ['mdn-user-menu', '.article-actions', '.metadata', 'pre', '.notecard'],
    css: 'nav.navigation{column-gap:.5rem !important;}nav.menu{flex-wrap:wrap;font-size:.875rem;}.menu__tab{white-space:nowrap;}.menu__tab-button,.menu__tab-link{padding-inline:.3rem !important;}',
  },
  {
    matches: ['*://medium.com/*', '*://*.medium.com/*'],
    ignore: ['nav', 'footer', '.metabar', '.js-postShareWidget'],
  },
  {
    matches: ['*://*.substack.com/*'],
    ignore: ['nav', '.subscription-widget', '.pencraft.pc-display-flex', '.footer'],
  },
  {
    matches: ['*://arxiv.org/*'],
    ignore: ['.extra-services', '.submission-history', '.extra-ref-citation', '#abs-outer .extra-services'],
  },
  {
    matches: ['*://*.bbc.com/*', '*://*.bbc.co.uk/*', '*://*.cnn.com/*', '*://*.nytimes.com/*', '*://*.theguardian.com/*'],
    ignore: ['nav', 'footer', '[data-component="ad-slot"]', '.advert', '#site-header', '.css-1yzxwqi'],
  },
  {
    matches: ['*://*.notion.site/*', '*://*.notion.so/*'],
    ignore: ['.notion-topbar', '.notion-sidebar', '.notion-peek-renderer'],
  },
  {
    matches: ['*://discord.com/*'],
    ignore: ['nav', '[class*="sidebar"]', '[class*="guilds"]', '[aria-label="Servers"]'],
  },
  {
    matches: ['*://docs.python.org/*'],
    ignore: ['.sphinxsidebar', '.related', '.footer', '.headerlink', '.copybutton'],
  },
  {
    matches: ['*://dev.to/*', '*://*.forem.com/*'],
    ignore: ['nav', '.crayons-layout__left-sidebar', '.crayons-layout__right-sidebar'],
  },
  {
    matches: ['*://react.dev/*'],
    // Tailwind arbitrary-height utility truncates the taller translated line
    css: "[class*='h-[40px]']{height:unset !important;}",
  },
];

export const BUILTIN_RULES: SiteRule[] = !__ILT_BUILTIN_RULES__
  ? []
  : ALL_RULES.filter((_, i) => !__ILT_RULES_OFF__.includes(i));