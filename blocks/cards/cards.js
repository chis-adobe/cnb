import { createOptimizedPicture } from '../../scripts/aem.js';
import {
  moveInstrumentation, getBlockId, toPagePath, fetchPageMetadata,
} from '../../scripts/scripts.js';
import { createCard } from '../card/card.js';
import { isSameOriginUrl, isHttpUrl } from '../../scripts/utils.js';

/* Label of the call to action on page-backed cards (the same for every card). */
const REFERENCE_CTA_LABEL = 'Learn More';
const PAGE_PATH_RE = /^\/[^\s]*$/;

/**
 * A page-backed (reference) row contains nothing but the path of a page on this site, typed as
 * plain text (e.g. /en/personal-banking) or as a link. Its card content (image, title,
 * description) comes from the referenced page's metadata.
 * @param {Element} row
 * @returns {string|null} the page path to fetch, or null for an ordinary authored row
 */
function getReferencePath(row) {
  if (row.querySelector('picture, img')) return null;
  const text = row.textContent.trim();
  const links = row.querySelectorAll('a[href]');
  if (links.length > 1) return null;
  if (links.length === 1 && links[0].textContent.trim() !== text) return null;
  const ref = links.length ? links[0].getAttribute('href') : text;
  if (!links.length && !PAGE_PATH_RE.test(ref)) return null;
  return toPagePath(ref);
}

/**
 * Rebuilds a reference row into the same cells an authored card has:
 * [image] [h3 title, description, "Learn More" link], so card variants style it unchanged.
 * @param {Element} row
 * @param {string} path page path returned by getReferencePath
 */
async function resolveReferenceRow(row, path) {
  const meta = await fetchPageMetadata(path);
  if (!meta?.title) return; // unresolved: keep the authored row as is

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
  title.textContent = meta.title;
  bodyCell.append(title);
  if (meta.description) {
    const description = document.createElement('p');
    description.textContent = meta.description;
    bodyCell.append(description);
  }
  const cta = document.createElement('p');
  const ctaLink = document.createElement('a');
  ctaLink.href = path;
  ctaLink.textContent = REFERENCE_CTA_LABEL;
  ctaLink.setAttribute('aria-label', `${REFERENCE_CTA_LABEL}: ${meta.title}`);
  cta.append(ctaLink);
  bodyCell.append(cta);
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
    const path = getReferencePath(row);
    return path ? resolveReferenceRow(row, path) : null;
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
