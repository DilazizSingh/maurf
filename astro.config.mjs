// @ts-check
import { defineConfig, fontProviders } from 'astro/config';
import { site } from './scripts/integrations.mjs';
import { SITE } from './src/data/site.mjs';

// https://astro.build/config
export default defineConfig({
  site: SITE.url,
  trailingSlash: 'ignore',
  // Inline CSS: no render-blocking stylesheet requests on first visit.
  build: { format: 'directory', inlineStylesheets: 'always' },
  integrations: [site()],
  // Self-hosted at build time with metric-matched fallbacks, so text does not jump when the font arrives.
  fonts: [
    {
      name: 'Bricolage Grotesque',
      cssVariable: '--font-display',
      provider: fontProviders.google(),
      weights: ['300 800'],
      styles: ['normal'],
      subsets: ['latin'],
      fallbacks: ['ui-sans-serif', 'system-ui', 'sans-serif'],
      options: { experimental: { variableAxis: { wdth: [[75, 100]], opsz: [[12, 96]] } } },
    },
    {
      name: 'JetBrains Mono',
      cssVariable: '--font-mono',
      provider: fontProviders.google(),
      weights: [400, 500],
      styles: ['normal'],
      subsets: ['latin'],
      fallbacks: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
    },
  ],
});
