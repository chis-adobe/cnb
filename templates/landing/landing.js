/*
 * Landing template — banking landing pages (Personal, Business & Commercial, Private Bank;
 * the source site's "hero-page" template).
 * Title, Description and Image are authored once in the page metadata block. They render the
 * page header here and are read by page-backed Cards on referring pages. The body holds the
 * page's long-form sections; it may stay empty until the page is fully imported.
 */
import { getMetadata } from '../../scripts/aem.js';
import { isHttpUrl } from '../../scripts/utils.js';

/**
 * Prepends a page header section built from page metadata (runs before decoration).
 * @param {Element} main
 */
export default function decorate(main) {
  if (main.querySelector('h1')) return; // the body already provides its own header

  // a raw section (direct child of main); decorateSections keeps the class: .section.landing-header
  const header = document.createElement('div');
  header.className = 'landing-header';

  const title = getMetadata('og:title');
  if (title) {
    const h1 = document.createElement('h1');
    h1.textContent = title;
    header.append(h1);
  }

  const description = getMetadata('description');
  if (description) {
    const p = document.createElement('p');
    p.className = 'landing-description';
    p.textContent = description;
    header.append(p);
  }

  const image = getMetadata('og:image');
  if (image && isHttpUrl(image)) {
    const picture = document.createElement('picture');
    const img = document.createElement('img');
    img.src = image;
    img.alt = '';
    img.loading = 'eager';
    img.fetchPriority = 'high';
    picture.append(img);
    const p = document.createElement('p');
    p.className = 'landing-image';
    p.append(picture);
    header.append(p);
  }

  main.prepend(header);
}
