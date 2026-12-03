/*
 * Teaser block — references other pages and renders them from their canonical page metadata.
 *
 * Authoring: one row per referenced page, containing a link (or a path) to that page.
 * Variants: `featured` (image, category, title, description, date, reading time) and
 * `compact` (category, title, reading time). No teaser text is authored on the referring page;
 * everything comes from the referenced page's metadata block, delivered as <meta> tags.
 */
import { getBlockId, resolveContentPath } from '../../scripts/scripts.js';
import { formatMetadataDate, isHttpUrl } from '../../scripts/utils.js';

const MAX_REFERENCES = 12;
/* links copied from this site's preview/live hosts are accepted; only their path is used */
const EDS_HOST_SUFFIXES = ['.aem.page', '.aem.live', '.hlx.page', '.hlx.live'];
const metaCache = new Map();

/**
 * Reads the referenced page's metadata from its delivered <head>.
 * @param {string} path Same-origin page path
 * @returns {Promise<Record<string, string>|null>}
 */
async function fetchPageMetadata(path) {
  if (!metaCache.has(path)) {
    metaCache.set(path, (async () => {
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
  return metaCache.get(path);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function buildTeaser(href, meta, featured) {
  const li = el('li', 'teaser-item');
  const link = el('a', 'teaser-link');
  link.href = href;

  if (featured && meta.image && isHttpUrl(meta.image)) {
    const media = el('div', 'teaser-image');
    const picture = document.createElement('picture');
    const img = document.createElement('img');
    img.src = meta.image;
    img.alt = ''; // decorative: the link text (title) describes the destination
    img.loading = 'lazy';
    picture.append(img);
    media.append(picture);
    link.append(media);
  }

  const body = el('div', 'teaser-body');
  if (meta.category) body.append(el('p', 'teaser-category', meta.category));
  body.append(el('h3', 'teaser-title', meta.title));
  if (featured && meta.description) body.append(el('p', 'teaser-description', meta.description));

  const details = [featured ? formatMetadataDate(meta.date) : '', meta.readingTime].filter(Boolean);
  if (details.length) body.append(el('p', 'teaser-details', details.join(' · ')));

  link.append(body);
  li.append(link);
  return li;
}

/**
 * Resolves an authored reference to a same-origin page path, or null if it is not a page of this site.
 * @param {string} ref Link href or plain path
 * @returns {string|null}
 */
function toPagePath(ref) {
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
 * @param {Element} block
 */
export default async function decorate(block) {
  const featured = block.classList.contains('featured');
  if (!featured) block.classList.add('compact');
  block.id = getBlockId('teaser');

  const refs = [...block.children].slice(0, MAX_REFERENCES).map((row) => {
    const a = row.querySelector('a[href]');
    return (a ? a.getAttribute('href') : row.textContent).trim();
  }).filter(Boolean);

  const items = await Promise.all(refs.map(async (ref) => {
    const path = toPagePath(ref);
    if (!path) return null;
    const meta = await fetchPageMetadata(path);
    if (!meta?.title) return null;
    return buildTeaser(path, meta, featured);
  }));

  const list = el('ul', 'teaser-list');
  items.filter(Boolean).forEach((item) => list.append(item));
  block.replaceChildren(list);
}
