/*
 * Article template — shared by City National stories and insights.
 * Page-level fields are authored once, in the page metadata block, and rendered here:
 *   Title → h1, Topic + Category → eyebrow, Publication Date + Reading Time → details line,
 *   Image → lead image. The page body holds only the long-form content.
 * The same metadata feeds the teaser block on referring pages.
 */
import { getMetadata } from '../../scripts/aem.js';
import { formatMetadataDate, isHttpUrl } from '../../scripts/utils.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/**
 * Prepends an article header section built from page metadata (runs before decoration).
 * @param {Element} main
 */
export default function decorate(main) {
  const title = getMetadata('og:title');
  // a raw section (direct child of main); decorateSections keeps the class: .section.article-header
  const header = el('div', 'article-header');

  const eyebrow = [getMetadata('topic'), getMetadata('category')].filter(Boolean).join(' ');
  if (eyebrow) header.append(el('p', 'article-eyebrow', eyebrow));

  // only render a title when the body doesn't already provide one
  if (title && !main.querySelector('h1')) header.append(el('h1', '', title));

  const details = [formatMetadataDate(getMetadata('publication-date')), getMetadata('reading-time')].filter(Boolean);
  if (details.length) header.append(el('p', 'article-details', details.join(' · ')));

  const image = getMetadata('og:image');
  if (image && isHttpUrl(image)) {
    const picture = document.createElement('picture');
    const img = document.createElement('img');
    img.src = image;
    img.alt = '';
    img.loading = 'eager';
    img.fetchPriority = 'high';
    picture.append(img);
    const p = el('p', 'article-image');
    p.append(picture);
    header.append(p);
  }

  main.prepend(header);
}
