import { createOptimizedPicture } from '../../scripts/aem.js';
import {
  moveInstrumentation, getBlockId, toPagePath, fetchPageMetadata,
} from '../../scripts/scripts.js';
import { createCard } from '../card/card.js';
import { isSameOriginUrl, isHttpUrl } from '../../scripts/utils.js';

/**
 * A reference row contains nothing but one link to a page of this site (no image, no other text).
 * Its card content (image, title, description) comes from the referenced page's metadata.
 * @param {Element} row
 * @returns {HTMLAnchorElement|null}
 */
function getReferenceLink(row) {
  if (row.querySelector('picture, img')) return null;
  const links = row.querySelectorAll('a[href]');
  if (links.length !== 1) return null;
  const [link] = links;
  if (row.textContent.trim() !== link.textContent.trim()) return null;
  return toPagePath(link.getAttribute('href')) ? link : null;
}

/**
 * Rebuilds a reference row into the same cells an authored card has:
 * [image] [h3 title, description, CTA link]. The authored link text is kept as the CTA label;
 * a bare link (text = URL) links the title instead.
 * @param {Element} row
 * @param {HTMLAnchorElement} link
 */
async function resolveReferenceRow(row, link) {
  const href = link.getAttribute('href');
  const meta = await fetchPageMetadata(toPagePath(href));
  if (!meta?.title) return; // unresolved: keep the authored link so the card still works

  const label = link.textContent.trim();
  const isBare = !label || label === href || label === link.href;
  const cells = [];

  if (meta.image && isHttpUrl(meta.image)) {
    const imageCell = document.createElement('div');
    const picture = document.createElement('picture');
    const img = document.createElement('img');
    img.src = meta.image;
    img.alt = ''; // decorative: the card title describes the destination
    img.loading = 'lazy';
    picture.append(img);
    imageCell.append(picture);
    cells.push(imageCell);
  }

  const bodyCell = document.createElement('div');
  const title = document.createElement('h3');
  if (isBare) {
    const titleLink = document.createElement('a');
    titleLink.href = href;
    titleLink.textContent = meta.title;
    title.append(titleLink);
  } else {
    title.textContent = meta.title;
  }
  bodyCell.append(title);
  if (meta.description) {
    const description = document.createElement('p');
    description.textContent = meta.description;
    bodyCell.append(description);
  }
  if (!isBare) {
    const cta = document.createElement('p');
    const ctaLink = document.createElement('a');
    ctaLink.href = href;
    ctaLink.textContent = label;
    cta.append(ctaLink);
    bodyCell.append(cta);
  }
  cells.push(bodyCell);
  row.replaceChildren(...cells);
}

export default async function decorate(block) {
  const blockId = getBlockId('cards');
  block.setAttribute('id', blockId);
  block.setAttribute('aria-label', `Cards for ${blockId}`);
  block.setAttribute('role', 'region');
  block.setAttribute('aria-roledescription', 'Cards');

  // page-backed cards: resolve link-only rows from the referenced pages' metadata
  await Promise.all([...block.children].map((row) => {
    const link = getReferenceLink(row);
    return link ? resolveReferenceRow(row, link) : null;
  }));

  /* change to ul, li */
  const ul = document.createElement('ul');
  [...block.children].forEach((row) => {
    ul.append(createCard(row));
  });
  ul.querySelectorAll('picture > img').forEach((img) => {
    // external (e.g. AEM Assets delivery) images keep their authored URL
    if (!isSameOriginUrl(img.src)) return;
    const optimizedPic = createOptimizedPicture(img.src, img.alt, false, [{ width: '750' }]);
    moveInstrumentation(img, optimizedPic.querySelector('img'));
    img.closest('picture').replaceWith(optimizedPic);
  });
  block.textContent = '';
  block.append(ul);
}
