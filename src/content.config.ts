import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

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

export const collections = { docs, blog };
