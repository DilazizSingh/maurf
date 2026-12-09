import { getCollection } from 'astro:content';
import { SITE } from '../data/site.mjs';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function GET() {
  const posts = (await getCollection('blog', (p) => !p.data.draft)).sort((a, b) => +b.data.published - +a.data.published);
  const items = posts
    .map((p) => {
      const url = `${SITE.url}/blog/${p.id}/`;
      return `<item><title>${esc(p.data.h1)}</title><link>${url}</link><guid>${url}</guid><description>${esc(p.data.description)}</description><pubDate>${p.data.published.toUTCString()}</pubDate></item>`;
    })
    .join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Maurf blog</title><link>${SITE.url}/blog/</link><description>Guides on agentic coding, multi-agent workflows and AI models from the makers of Maurf.</description><language>en</language>${items}</channel></rss>`;
  return new Response(xml, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
}
