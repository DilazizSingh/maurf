import { readFile } from 'node:fs/promises';
import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { changelogSections } from './lib/releases.mjs';

const docs = defineCollection({
  loader: glob({ base: './src/content/docs', pattern: '**/*.md' }),
  schema: z.object({
    title: z.string(), // <title>, ≤ 60 characters with the suffix
    h1: z.string(),
    description: z.string(), // meta description, 120–160 characters
    section: z.enum(['Start here', 'Agents', 'Models', 'Workspace', 'Help']),
    order: z.number(),
    summary: z.string(), // one line for the docs hub
    updated: z.coerce.date(),
  }),
});

const blog = defineCollection({
  loader: glob({ base: './src/content/blog', pattern: '**/*.md' }),
  schema: z.object({
    title: z.string(),
    h1: z.string(),
    description: z.string(),
    published: z.coerce.date(),
    updated: z.coerce.date().optional(),
    tags: z.array(z.string()).default([]),
    draft: z.boolean().default(false),
  }),
});

// Release notes, one entry per version (id = "0.9.0"), from the app's CHANGELOG.md two folders up. That file is what the
// release workflow publishes as each release's notes, so the changelog and download pages read it directly.
const changelog = defineCollection({
  loader: {
    name: 'changelog',
    async load({ config, renderMarkdown, store, logger }) {
      const file = new URL('../../CHANGELOG.md', config.root);
      const md = await readFile(file, 'utf8').catch(() => '');
      if (!md) logger.warn('CHANGELOG.md not found; release notes come from GitHub only.');
      store.clear();
      for (const { version, date, body } of changelogSections(md)) {
        store.set({ id: version, data: { version, date }, rendered: await renderMarkdown(body, { fileURL: file }) });
      }
    },
  },
});

export const collections = { docs, blog, changelog };
