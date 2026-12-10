// One place for the facts every page repeats. Shared by pages, the build integrations and the audit script.
export const SITE = {
  name: 'Maurf',
  url: 'https://maurf.com',
  // One-sentence definition used in meta, JSON-LD and the home hero. Keep it identical everywhere.
  definition:
    'Maurf is a free, open-source desktop AI coding agent IDE built in Rust, where several AI agents plan, code, test and review together and you bring your own API key.',
  repo: 'https://github.com/DilazizSingh/maurf',
  releases: 'https://github.com/DilazizSingh/maurf/releases',
  releasesFeed: 'https://github.com/DilazizSingh/maurf/releases.atom',
  issues: 'https://github.com/DilazizSingh/maurf/issues',
  newIssue: 'https://github.com/DilazizSingh/maurf/issues/new',
  license: 'https://github.com/DilazizSingh/maurf/blob/main/LICENSE',
  email: 'dilaziz.singh181207@gmail.com',
  emailWork: 'work.dhavalgupta@gmail.com',
  // Profiles for Organization.sameAs and the footer. Add X, Discord, YouTube... here when they exist.
  social: [{ name: 'GitHub', url: 'https://github.com/DilazizSingh/maurf' }],
  // Flip to true once the release workflow signs and notarizes (see RELEASING.md in the app repo).
  signed: { windows: false, macos: false },
  locale: 'en_US',
};

export const NAV = [
  { href: '/features/', label: 'Features' },
  { href: '/multi-agent/', label: 'Multi-agent' },
  { href: '/demo/', label: 'Live demo' },
  { href: '/docs/', label: 'Docs' },
  { href: '/blog/', label: 'Blog' },
];

export const FOOTER = [
  {
    title: 'Product',
    links: [
      { href: '/features/', label: 'Features' },
      { href: '/how-it-works/', label: 'How it works' },
      { href: '/multi-agent/', label: 'Multi-agent coding' },
      { href: '/use-cases/', label: 'Use cases' },
      { href: '/demo/', label: 'Live demo' },
      { href: '/download/', label: 'Download' },
    ],
  },
  {
    title: 'Learn',
    links: [
      { href: '/docs/get-started/', label: 'Get started' },
      { href: '/docs/models-and-api-keys/', label: 'Models and API keys' },
      { href: '/docs/', label: 'Documentation' },
      { href: '/blog/', label: 'Blog' },
      { href: '/faq/', label: 'FAQ' },
      { href: '/changelog/', label: 'Changelog' },
    ],
  },
  {
    title: 'Project',
    links: [
      { href: '/about/', label: 'About and roadmap' },
      { href: '/security/', label: 'Security and privacy' },
      { href: SITE.repo, label: 'Source on GitHub' },
      { href: SITE.issues, label: 'Report an issue' },
      { href: '/privacy/', label: 'Privacy policy' },
      { href: '/terms/', label: 'Terms' },
    ],
  },
];

// The 14 providers the app ships with, with the page where each one issues keys (from src/modules/ai/config.ts in the app).
export const PROVIDERS = [
  { id: 'openai', name: 'OpenAI', kind: 'cloud', keys: 'https://platform.openai.com/api-keys', logo: 'openai.webp' },
  { id: 'anthropic', name: 'Anthropic', kind: 'cloud', keys: 'https://console.anthropic.com/settings/keys', logo: 'claude.png' },
  { id: 'google', name: 'Google Gemini', kind: 'cloud', keys: 'https://aistudio.google.com/apikey', logo: 'gemini.webp' },
  { id: 'xai', name: 'xAI', kind: 'cloud', keys: 'https://console.x.ai/', logo: 'xai.webp' },
  { id: 'cerebras', name: 'Cerebras', kind: 'cloud', keys: 'https://cloud.cerebras.ai/', logo: 'cerebras.webp' },
  { id: 'groq', name: 'Groq', kind: 'cloud', keys: 'https://console.groq.com/keys', logo: 'groq.png' },
  { id: 'deepseek', name: 'DeepSeek', kind: 'cloud', keys: 'https://platform.deepseek.com/api_keys', logo: 'deepseek.webp' },
  { id: 'mistral', name: 'Mistral', kind: 'cloud', keys: 'https://console.mistral.ai/api-keys/', logo: 'mistral.png' },
  { id: 'openrouter', name: 'OpenRouter', kind: 'gateway', keys: 'https://openrouter.ai/keys', logo: 'open-router.png' },
  { id: 'nvidia', name: 'NVIDIA NIM', kind: 'gateway', keys: 'https://build.nvidia.com/settings/api-keys', logo: 'nvidia.png' },
  { id: 'ollama', name: 'Ollama', kind: 'local', keys: 'https://ollama.com/download', port: 'http://localhost:11434/v1' },
  { id: 'lmstudio', name: 'LM Studio', kind: 'local', keys: 'https://lmstudio.ai/docs/basics/server', port: 'http://localhost:1234/v1' },
  { id: 'mlx', name: 'MLX', kind: 'local', keys: 'https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/SERVER.md', port: 'http://127.0.0.1:8080/v1' },
  { id: 'custom', name: 'Any OpenAI-compatible endpoint', kind: 'custom', keys: '' },
];

export const CLI_AGENTS = ['Claude Code', 'Codex', 'Gemini CLI', 'Pi', 'OpenCode', 'Grok'];

/** Absolute URL for a site path. */
export const abs = (path) => new URL(path, SITE.url).href;

/** File name of a page's social image: "/" -> home, "/blog/x/" -> blog-x. Shared with the OG build step. */
export const ogSlug = (pathname) => pathname.replace(/^\/+|\/+$/g, '').replace(/\//g, '-') || 'home';
