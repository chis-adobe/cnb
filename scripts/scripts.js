import {
  loadHeader,
  loadFooter,
  decorateIcons,
  decorateBlock,
  decorateBlocks,
  decorateTemplateAndTheme,
  getMetadata,
  waitForFirstImage,
  loadBlock,
  loadSection,
  loadSections,
  loadCSS,
  readBlockConfig,
  toClassName,
  loadScript,
  buildBlock,
} from './aem.js';
import { applySectionBackgroundDecorations, decorateNestedSections } from './feature-flags/sections.js';
import loadThemeSpreadSheetConfig from './feature-flags/theme-sheet.js';
import { decorateSpanTags } from './feature-flags/bracket-tags.js';
import { isVideoLink } from './utils.js';
import FEATURES from './feature-flags/features.js';

if (window.trustedTypes && window.trustedTypes.createPolicy) {
  const innerTT = window.trustedTypes.createPolicy('tt-inner', {
    createHTML: (s) => s, // avoid stack overflow
  });

  window.trustedTypes.createPolicy('default', {
    createHTML: (input, type, sink) => {
      let processedInput = input;
      if (/srcdoc\s*=/i.test(processedInput)) {
        const doc = new DOMParser().parseFromString(innerTT.createHTML(processedInput), 'text/html');
        doc.querySelectorAll('iframe[srcdoc]').forEach((el) => el.removeAttribute('srcdoc'));
        processedInput = doc.body.innerHTML;
      }
      if (sink.includes('createContextualFragment') || sink.includes('Document write')) {
        const doc = new DOMParser().parseFromString(innerTT.createHTML(processedInput), 'text/html');
        doc.querySelectorAll('script').forEach((el) => el.remove());
        processedInput = doc.body.innerHTML;
      }
      return processedInput;
    },
    createScriptURL: (input) => input,
    createScript: (input) => input,
  });
}

/** Set max sections/children to process (CWE-770). */
const MAX_SECTIONS = 100;
const MAX_SECTION_CHILDREN = 200;

/** Keys that must not be used for object/dataset assignment (CWE-915). */
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Returns true if key is safe for plain object or dataset assignment.
 * @param {string} key Property name
 * @returns {boolean}
 */
function isSafeObjectKey(key) {
  return typeof key === 'string' && key.length > 0
    && !UNSAFE_OBJECT_KEYS.has(key)
    && !key.startsWith('__');
}

// DOMPurify loaded once for HTML sanitization (mitigates DOM XSS from contentMap/dataset)
let domPurifyReady = null;

/**
 * Ensures DOMPurify is loaded. Resolves with the script load. Safe to call multiple times.
 * @returns {Promise<void>}
 */
export async function ensureDOMPurify() {
  if (!domPurifyReady) {
    const base = window.hlx?.codeBasePath ?? '';
    domPurifyReady = loadScript(`${base}/scripts/dompurify.min.js`);
  }
  return domPurifyReady;
}

/**
 * Universal Editor use
 * Moves all the attributes from a given elmenet to another given element.
 * @param {Element} from the element to copy attributes from
 * @param {Element} to the element to copy attributes to
 */
export function moveAttributes(from, to, attributes) {
  if (!attributes) {
    // eslint-disable-next-line no-param-reassign
    attributes = [...from.attributes].map(({ nodeName }) => nodeName);
  }
  attributes.forEach((attr) => {
    const value = from.getAttribute(attr);
    if (value) {
      // DA UE doesn't like the ?. operator, but I know it works with Xwalk
    // to?.setAttribute(attr, value);
    // from?.removeAttribute(attr);
      to.setAttribute(attr, value);
      from.removeAttribute(attr);
    }
  });
}

/**
 * Universal Editor use
 * Move instrumentation attributes from a given element to another given element.
 * @param {Element} from the element to copy attributes from
 * @param {Element} to the element to copy attributes to
 */
export function moveInstrumentation(from, to) {
  moveAttributes(
    from,
    to,
    [...from.attributes]
      .map(({ nodeName }) => nodeName)
      .filter((attr) => attr.startsWith('data-aue-') || attr.startsWith('data-richtext-')),
  );
}

/* === LOCAL CONTENT PREVIEW ===
 * The local dev server (aem up --html-folder content) serves workspace pages under /content/.
 * When previewing that way, root-relative content paths (/fragments/en/nav, /en/...) are mapped
 * to /content/... so fragments, references and internal links resolve to the workspace copy.
 * On aem.page / aem.live / production hosts this is a no-op.
 */
const LOCAL_CONTENT_PREFIX = '/content';

/**
 * @returns {string} '/content' when previewing workspace content locally, otherwise ''
 */
export function getContentBasePath() {
  const { hostname, pathname } = window.location;
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
  return isLocal && pathname.startsWith(`${LOCAL_CONTENT_PREFIX}/`) ? LOCAL_CONTENT_PREFIX : '';
}

/**
 * Maps a root-relative content path to the path the current environment serves it from.
 * @param {string} path Root-relative path, e.g. /fragments/nav or /about-us/media/stories/x
 * @returns {string}
 */
export function resolveContentPath(path) {
  const base = getContentBasePath();
  if (!base || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return path;
  if (path === base || path.startsWith(`${base}/`)) return path;
  if (/^\/(?:scripts|styles|blocks|icons|fonts|templates|tools)\//.test(path)) return path;
  const pagePath = path.endsWith('/') ? `${path}index` : path;
  return `${base}${pagePath}`;
}

/**
 * Rewrites same-origin root-relative links for local content preview (no-op elsewhere).
 * @param {Element} element
 */
function localizeLinks(element) {
  if (!getContentBasePath()) return;
  element.querySelectorAll('a[href^="/"]').forEach((a) => {
    a.setAttribute('href', resolveContentPath(a.getAttribute('href')));
  });
}
/* === END LOCAL CONTENT PREVIEW === */

/* === LANGUAGE ROOTS ===
 * Visitor-facing content lives under a language root (/en/...). The language comes from the first
 * path segment and selects the shared fragments (/fragments/{language}/nav and /footer).
 */
const LANGUAGES = ['en'];
const DEFAULT_LANGUAGE = 'en';

/**
 * @returns {string} language of the current page, e.g. 'en'
 */
export function getLanguage() {
  const path = window.location.pathname.slice(getContentBasePath().length);
  const [, first] = path.split('/');
  return LANGUAGES.includes(first) ? first : DEFAULT_LANGUAGE;
}

/**
 * Default path of a language-specific shared fragment (page metadata can override it).
 * @param {string} name Fragment name, e.g. 'nav' or 'footer'
 * @returns {string} e.g. /fragments/en/nav
 */
export function getLanguageFragmentPath(name) {
  return `/fragments/${getLanguage()}/${name}`;
}
/* === END LANGUAGE ROOTS === */

/* === PAGE REFERENCES ===
 * Blocks that reference other pages (teaser, cards) author only a link; the referenced page's
 * canonical fields are read from its page metadata block, which Edge Delivery delivers as <meta>
 * tags in the page <head>. Updating a page's metadata (and previewing/publishing it) updates every
 * referring block without editing the blocks. Pages with an empty body still resolve.
 */
/* links copied from this site's preview/live hosts are accepted; only their path is used */
const EDS_HOST_SUFFIXES = ['.aem.page', '.aem.live', '.hlx.page', '.hlx.live'];
const pageMetadataCache = new Map();

/**
 * Resolves an authored reference to a page path of this site, or null when it is not one.
 * @param {string} ref Link href or plain path
 * @returns {string|null} path to fetch in the current environment
 */
export function toPagePath(ref) {
  try {
    const url = new URL(ref, window.location.href);
    const isSite = url.origin === window.location.origin
      || EDS_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
    return isSite && url.protocol.startsWith('http') ? resolveContentPath(url.pathname) : null;
  } catch {
    return null;
  }
}

/**
 * Reads a referenced page's canonical metadata from its delivered <head>.
 * @param {string} path Page path returned by {@link toPagePath}
 * @returns {Promise<Record<string, string>|null>} null when the page cannot be loaded
 */
export async function fetchPageMetadata(path) {
  if (!pageMetadataCache.has(path)) {
    pageMetadataCache.set(path, (async () => {
      const resp = await fetch(path);
      if (!resp.ok) return null;
      const doc = new DOMParser().parseFromString(await resp.text(), 'text/html');
      const read = (name) => {
        const attr = name.includes(':') ? 'property' : 'name';
        return doc.head.querySelector(`meta[${attr}="${name}"]`)?.content?.trim() || '';
      };
      return {
        title: read('og:title') || doc.title,
        description: read('description'),
        image: read('og:image'),
        category: read('category'),
        readingTime: read('reading-time'),
        date: read('publication-date'),
      };
    })().catch(() => null));
  }
  return pageMetadataCache.get(path);
}
/* === END PAGE REFERENCES === */

/* add a block id_number to a block instance (when any decorate(block) defines it)
  to be used for martech tracking, aria-controls, aria-labelledby, etc.
*/
const blockIds = new Map();
export function getBlockId(name) {
  const forBlock = blockIds.get(name) ?? 0;
  blockIds.set(name, forBlock + 1);
  return `${name}_${forBlock}`;
}

/**
 * load fonts.css and set a session storage flag
 */
async function loadFonts() {
  await loadCSS(`${window.hlx.codeBasePath}/styles/fonts.css`);
  if (!window.location.hostname.includes('localhost')) sessionStorage.setItem('fonts-loaded', 'true');
}

/**
 * Loads a bare `/fragments/` link's fragment and inserts it in place via replaceWithFragment.
 * @param {Element} main The container element (used to find the link's raw section)
 * @param {HTMLAnchorElement} fragment The bare fragment link
 * @param {(path: string) => Promise<Element>} loadFragment
 * @param {(el: Element, section: Element, fragment: Element) => void} replaceWithFragment
 */
async function insertFragmentLink(main, fragment, loadFragment, replaceWithFragment) {
  try {
    const { pathname } = new URL(fragment.href);
    const frag = await loadFragment(pathname);
    if (!frag) return;

    // walk up to the raw (pre-decoration) section: a direct child of main
    const p = fragment.parentElement;
    let section = p;
    while (section.parentElement !== main) section = section.parentElement;

    replaceWithFragment(p, section, frag);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('Fragment loading failed', error);
  }
}

/**
 * Turns `/widgets/...` links into widget blocks.
 * added 20260610
 * @param {Element} main The container element
 */
function buildWidgetAutoBlocks(main) {
  const widgetLinks = [...main.querySelectorAll('a[href*="/widgets/"]')];
  widgetLinks.forEach((link) => {
    if (link.closest('.widget')) return;
    const newLink = link.cloneNode(true);
    const widgetBlock = buildBlock('widget', { elems: [newLink] });
    const p = link.closest('p');
    if (
      p
      && p.querySelectorAll('a').length === 1
      && p.querySelector('a') === link
      && p.textContent.trim() === link.textContent.trim()
    ) {
      p.replaceWith(widgetBlock);
    } else {
      link.replaceWith(widgetBlock);
    }
  });
}

/**
 * Builds all synthetic blocks in a container element.
 * @param {Element} main The container element
 */
function buildAutoBlocks(main) {
  try {
    // auto embed `*/fragments/*` links
    if (FEATURES.fragmentLinks) {
      const fragments = [...main.querySelectorAll('a[href*="/fragments/"]')].filter((f) => !f.closest('.fragment'));
      if (fragments.length > 0) {
        // eslint-disable-next-line import/no-cycle
        import('../blocks/fragment/fragment.js').then(({ loadFragment, replaceWithFragment }) => {
          fragments.forEach((fragment) => insertFragmentLink(main, fragment, loadFragment, replaceWithFragment));
        });
      }
    }

    buildWidgetAutoBlocks(main);

    // auto-embed bare YouTube/Vimeo links, wherever they appear
    if (FEATURES.videoLinks) {
      const videoLinks = [...main.querySelectorAll('a[href]')]
        .filter((a) => !a.closest('.embed, .video') && isVideoLink(a.href)
          // bare links only: the link text is the URL (icon or labelled links stay links)
          && a.textContent.trim().replace(/\/$/, '') === a.href.replace(/\/$/, ''));
      videoLinks.forEach((a) => {
        const { parentElement } = a;
        const embedBlock = buildBlock('embed', { elems: [a] });
        parentElement.replaceWith(embedBlock);
        decorateBlock(embedBlock);
        loadBlock(embedBlock);
      });
    }

  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('Auto Blocking failed', error);
  }
}

/**
 * Hosts considered "local" — links to these open in the same tab.
 * Everything else (plus any PDF) opens in a new tab.
 */
const LOCAL_HOSTS = new Set(['localhost']);
const LOCAL_HOST_SUFFIXES = ['.page', '.live'];

/**
 * @param {URL} url
 * @returns {boolean} true when the URL points at a first-party/local host
 */
function isLocalUrl(url) {
  const host = url.hostname.toLowerCase();
  if (host === window.location.hostname.toLowerCase()) return true;
  if (LOCAL_HOSTS.has(host)) return true;
  return LOCAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Opens external links (and any PDF) in a new tab. First-party links to local
 * hosts keep their default same-tab behavior. In-page anchors and non-http(s)
 * schemes (mailto:, tel:, etc.) are left untouched.
 * @param {Element} element The container element
 */
export function decorateExternalLinks(element) {
  element.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#')) return;

    let url;
    try {
      url = new URL(href, window.location.href);
    } catch {
      return;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

    const isPdf = url.pathname.toLowerCase().endsWith('.pdf');
    if (isLocalUrl(url) && !isPdf) return;

    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });
}

function a11yLinks(main) {
  const links = main.querySelectorAll('a');
  links.forEach((link) => {
    let label = link.textContent;
    if (!label && link.querySelector('span.icon')) {
      const icon = link.querySelector('span.icon');
      label = icon ? icon.classList[1]?.split('-')[1] : label;
    }
    link.setAttribute('aria-label', label);
  });
}

function autolinkModals(doc) {
  doc.addEventListener('click', async (e) => {
    const origin = e.target.closest('a');
    if (origin && origin.href && origin.href.includes('/modals/')) {
      e.preventDefault();
      const { openModal } = await import(`${window.hlx.codeBasePath}/blocks/modal/modal.js`);
      openModal(origin.href);
    }
  });
}

/**
 * Decorates formatted links to style them as buttons.
 * @param {HTMLElement} main The main container element
 */
export function decorateButtons(main) {
  main.querySelectorAll('p a[href]').forEach((a) => {
    a.title = a.title || a.textContent;
    const p = a.closest('p');
    const text = a.textContent.trim();

    // quick structural checks
    if (a.querySelector('img') || p.textContent.trim() !== text) return;

    // skip URL display links
    try {
      if (new URL(a.href).href === new URL(text, window.location).href) return;
    } catch { /* continue */ }

    // require authored formatting for buttonization
    const strong = a.closest('strong');
    const em = a.closest('em');
    if (!strong && !em) return;

    p.className = 'button-wrapper';
    a.className = 'button';
    if (strong && em) { // high-impact call-to-action
      a.classList.add('accent');
      const outer = strong.contains(em) ? strong : em;
      outer.replaceWith(a);
    } else if (strong) {
      a.classList.add('primary');
      strong.replaceWith(a);
    } else {
      a.classList.add('secondary');
      em.replaceWith(a);
    }
  });
}

/* === SECTIONS === */

/**
 * Decorates all sections in a container element.
 * @param {Element} main The container element
 */
export function decorateSections(main) {
  const sectionEls = main.querySelectorAll(':scope > div');
  const sectionLimit = Math.min(sectionEls.length, MAX_SECTIONS);
  for (let si = 0; si < sectionLimit; si += 1) {
    const section = sectionEls.item(si);
    const wrappers = [];
    let defaultContent = false;
    // Snapshot children so moving nodes during iteration doesn't invalidate indices
    const sectionChildren = [...section.children].slice(0, MAX_SECTION_CHILDREN);
    sectionChildren.forEach((e) => {
      // from the da boilerplate
      if (e.classList.contains('richtext')) {
        e.removeAttribute('class');
        if (!defaultContent) {
          const wrapper = document.createElement('div');
          wrapper.classList.add('default-content-wrapper');
          wrappers.push(wrapper);
          defaultContent = true;
        } // end da boilerplate
      } else if (e.tagName === 'DIV' || !defaultContent) {
        const wrapper = document.createElement('div');
        wrappers.push(wrapper);
        defaultContent = e.tagName !== 'DIV';
        if (defaultContent) wrapper.classList.add('default-content-wrapper');
      }
      wrappers.at(-1)?.append(e);
    });

    // Add wrapped content back
    wrappers.forEach((wrapper) => section.append(wrapper));
    section.classList.add('section');
    section.setAttribute('data-section-status', 'initialized');
    section.style.display = 'none';

    // Process section metadata was removed from adobe/aem-boilerplate but AEMaaCS pipeline requires it
    // see https://github.com/adobe-rnd/aem-boilerplate-xwalk/pull/95
    const sectionMeta = section.querySelector('div.section-metadata');
    if (sectionMeta) {
      const meta = readBlockConfig(sectionMeta);
      Object.entries(meta).forEach(([key, value]) => {
        if (key === 'style') {
          const styleStr = typeof value === 'string' ? value : '';
          const styles = styleStr
            .split(',')
            .filter((style) => style)
            .map((style) => toClassName(style.trim()));
          styles.forEach((style) => section.classList.add(style));
        } else if (isSafeObjectKey(key)) {
          section.setAttribute(`data-${key}`, String(value ?? ''));
        }
      });
      sectionMeta.parentNode.remove();
    }

    // Apply background decorations from data-* attributes (set via section-metadata or by the platform)
    if (FEATURES.sectionBackground) {
      applySectionBackgroundDecorations(section, {
        background: section.getAttribute('data-background') || '',
        'background-color': section.getAttribute('data-background-color') || '',
        'background-image': section.getAttribute('data-background-image') || '',
      });
    }
  }
}

/* === END SECTIONS === */


/**
 * Decorates the main element.
 * @param {Element} main The main element
 */
export function decorateMain(main) {
  // hopefully forward compatible button decoration
  decorateIcons(main);
  localizeLinks(main);
  buildAutoBlocks(main);
  decorateSections(main);
  decorateBlocks(main);
  if (FEATURES.nestedSections) decorateNestedSections(main);
  decorateButtons(main);
  a11yLinks(main);
  if (FEATURES.spanTags) decorateSpanTags(main);
}

/* === TEMPLATES ===
 * A page opts into a template with the `template` page-metadata field. Each template lives in
 * /templates/{name}/{name}.css + {name}.js; the JS default export receives <main> before
 * decoration. Only templates listed here are loaded.
 */
const TEMPLATES = ['article', 'landing'];

/**
 * Loads the CSS and JS of the page template named in metadata, if any.
 * @param {Element} main
 */
async function loadTemplate(main) {
  const template = toClassName(getMetadata('template'));
  if (!template || !TEMPLATES.includes(template)) return;
  try {
    const base = `${window.hlx.codeBasePath}/templates/${template}/${template}`;
    const [mod] = await Promise.all([import(`${base}.js`), loadCSS(`${base}.css`)]);
    if (mod.default) await mod.default(main);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(`Template ${template} failed to load`, error);
  }
}
/* === END TEMPLATES === */

/**
 * Loads everything needed to get to LCP.
 * @param {Element} doc The container element
 */
async function loadEager(doc) {
  document.documentElement.lang = getLanguage();
  decorateTemplateAndTheme();
  if (FEATURES.themeSheet) loadThemeSpreadSheetConfig();
  if (getMetadata('breadcrumbs').toLowerCase() === 'true') {
    doc.body.dataset.breadcrumbs = true;
  }
  const main = doc.querySelector('main');
  if (main) {
    await loadTemplate(main);
    decorateMain(main);
    document.body.classList.add('appear');
    await loadSection(main.querySelector('.section'), waitForFirstImage);
  }

  /* if desktop (proxy for fast connection) or fonts already loaded, load fonts.css */
  if (window.matchMedia('(min-width: 900px)').matches || sessionStorage.getItem('fonts-loaded')) {
    loadFonts();
  }
}

/**
 * Loads everything that doesn't need to be delayed.
 * @param {Element} doc The container element
 */
async function loadLazy(doc) {
  autolinkModals(doc);

  const main = doc.querySelector('main');
  await loadSections(main);

  const loadQuickEdit = async (...args) => {
    // eslint-disable-next-line import/no-cycle
    const { default: initQuickEdit } = await import('../tools/quick-edit/quick-edit.js');
    initQuickEdit(...args);
  };

  const addSidekickListeners = (sk) => {
    sk.addEventListener('custom:quick-edit', loadQuickEdit);
  };

  const sk = document.querySelector('aem-sidekick');
  if (sk) {
    addSidekickListeners(sk);
  } else {
    // wait for sidekick to be loaded
    document.addEventListener('sidekick-ready', () => {
    // sidekick now loaded
      addSidekickListeners(document.querySelector('aem-sidekick'));
    }, { once: true });
  }

  (() => {
    const hasQE = new URL(window.location.href).searchParams.has('quick-edit');
    if (hasQE) import('../tools/quick-edit/quick-edit.js').then((mod) => mod.default());
  })();

  loadHeader(doc.querySelector('body > header'));
  loadFooter(doc.querySelector('body > footer'));

  loadCSS(`${window.hlx.codeBasePath}/styles/lazy-styles.css`);
  loadFonts();
}

/**
 * Loads everything that happens a lot later,
 * without impacting the user experience.
 */
function loadDelayed() {
  import('./consent-check.js');
}

/* DA specific sidekick */
async function loadSidekick() {
  if (document.querySelector('aem-sidekick')) {
    import('../tools/sidekick/sidekick.js');
    return;
  }

  document.addEventListener('sidekick-ready', () => {
    import('../tools/sidekick/sidekick.js');
  });
}

export async function loadPage() {
  await loadEager(document);
  await loadLazy(document);
  loadDelayed();
  loadSidekick();
}

// DA UE Editor support before page load
if (window.location.hostname.includes('ue.da.live')) {
  await import(`${window.hlx.codeBasePath}/ue/scripts/ue.js`).then(({ default: ue }) => ue());
}
loadPage();

/* new DA NX stuff */
const { searchParams, origin } = new URL(window.location.href);
const branch = searchParams.get('nx') || 'main';

export const NX_ORIGIN = branch === 'local' || origin.includes('localhost') ? 'http://localhost:6456/nx' : 'https://da.live/nx';

(async function loadDa() {
  /* eslint-disable import/no-unresolved */
  if (searchParams.get('dapreview')) {
    import('https://da.live/scripts/dapreview.js')
      .then(({ default: daPreview }) => daPreview(loadPage));
  }
  if (searchParams.get('daexperiment')) {
    import(`${NX_ORIGIN}/public/plugins/exp/exp.js`);
  }
}());
