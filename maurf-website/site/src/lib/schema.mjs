// JSON-LD builders. Only facts the site can stand behind: no ratings or reviews until real ones exist.
import { PEOPLE, SITE, abs } from '../data/site.mjs';
import { PLATFORMS } from './releases.mjs';

const ORG_ID = `${SITE.url}/#organization`;

export const organization = () => ({
  '@type': 'Organization',
  '@id': ORG_ID,
  name: SITE.name,
  url: SITE.url,
  logo: abs('/apple-touch-icon.png'),
  email: PEOPLE.map((p) => p.email),
  founder: PEOPLE.map((p) => ({ '@type': 'Person', name: p.name, email: p.email })),
  ...(SITE.social.length ? { sameAs: SITE.social.map((s) => s.url) } : {}),
});

export const website = () => ({
  '@type': 'WebSite',
  '@id': `${SITE.url}/#website`,
  name: SITE.name,
  url: SITE.url,
  description: SITE.definition,
  publisher: { '@id': ORG_ID },
  inLanguage: 'en',
});

/** release: from src/lib/releases.mjs, or null before the first release. */
export function softwareApplication(release) {
  const files = release ? PLATFORMS.filter((p) => release.files[p.key]).map((p) => release.files[p.key].url) : [];
  return {
    '@type': 'SoftwareApplication',
    '@id': `${SITE.url}/#app`,
    name: SITE.name,
    description: SITE.definition,
    applicationCategory: 'DeveloperApplication',
    applicationSubCategory: 'Integrated development environment',
    operatingSystem: 'macOS 13 or later, Windows 10, Windows 11, Linux',
    url: SITE.url,
    downloadUrl: files.length ? files : abs('/download/'),
    installUrl: abs('/download/'),
    ...(release ? { softwareVersion: release.version, ...(release.date ? { datePublished: release.date.slice(0, 10) } : {}) } : {}),
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    publisher: { '@id': ORG_ID },
    screenshot: abs('/images/workspace-dark.webp'),
  };
}

/** items: [{ name, href }], home first. */
export const breadcrumbList = (items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: abs(it.href) })),
});

/** items: [{ q, a }] with `a` as plain text. */
export const faqPage = (items) => ({
  '@type': 'FAQPage',
  mainEntity: items.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
});

export const article = ({ title, description, path, published, updated, image, section = 'Blog', type = 'BlogPosting' }) => ({
  '@type': type,
  headline: title,
  description,
  url: abs(path),
  mainEntityOfPage: abs(path),
  image: abs(image),
  datePublished: published,
  dateModified: updated ?? published,
  articleSection: section,
  inLanguage: 'en',
  author: { '@type': 'Organization', '@id': ORG_ID, name: SITE.name, url: SITE.url },
  publisher: { '@id': ORG_ID },
});

/** Wraps nodes in one @graph so a page has a single JSON-LD block. */
export const graph = (nodes) =>
  JSON.stringify({ '@context': 'https://schema.org', '@graph': nodes.filter(Boolean) }).replace(/</g, '\\u003c');
