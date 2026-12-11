// Content-Security-Policy for each built page, from its finished HTML (scripts/integrations.mjs). Scripts run only from
// this site or when they are byte-for-byte an inline script the page was built with, so nothing injected into a page
// can run. Hashing the output covers is:inline scripts too, which Astro's own security.csp leaves out.
import { createHash } from 'node:crypto';

const hash = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;
const origin = (url) => (url ? new URL(url).origin : '');

/** The policy for one page. `analytics` and `releases` are optional URLs (PUBLIC_ANALYTICS_SRC, RELEASES_URL). */
export function cspFor(html, { analytics = '', releases = '' } = {}) {
  const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter(([, attrs]) => !/\bsrc=/.test(attrs) && !/application\/ld\+json/.test(attrs))
    .map(([, , body]) => hash(body));
  const list = (...items) => [...new Set(items.filter(Boolean))].join(' ');
  return [
    "default-src 'self'",
    `script-src ${list("'self'", origin(analytics), ...inline)}`,
    // Style injection can't run code; style="" attributes and the inlined stylesheets stay simple.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${list("'self'", 'https://api.github.com', origin(analytics), origin(releases))}`,
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

/** The page with its policy as a <meta>, right after <meta charset> so it covers every script that follows. */
export function withCsp(html, csp) {
  const tag = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  return /<meta charset[^>]*>/i.test(html) ? html.replace(/<meta charset[^>]*>/i, (m) => m + tag) : html.replace(/<head[^>]*>/i, (m) => m + tag);
}
