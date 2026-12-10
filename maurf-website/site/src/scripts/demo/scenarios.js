// Scripted data for the interactive demo. Nothing here calls a model: every message, tool call,
// diff and number is written by hand to show how the real app behaves.
//
// Step kinds:
//   user   the prompt the visitor "sent"
//   say    agent text, streamed (supports **bold**, `code` and "- " bullet lines)
//   tool   a tool call row: { icon: read|search|run|edit|map|plan, label, detail, meta }
//   term   lines printed in the terminal panel ({ t: text, c: ok|err|dim|cmd })
//   open   open an editor tab: { file } shows code, { diff } shows a diff, { board: true } shows Mission Control
//   todos  the agent's todo list
//   ask    stop and wait for the visitor: { title, detail, diff?, approve, deny, onDeny: [steps] }
//   board  Mission Control changes: { plan } | { agent, state, step, note } | { feed }
//   review the final accept / reject bar: { files, summary }
//   wait   pause in ms

export const PROJECT = {
  name: 'pocket-ledger',
  branch: 'main',
  tree: [
    { d: 'src', open: true, kids: [
      { d: 'api', open: true, kids: ['invoices.ts', 'invoices.test.ts'] },
      { d: 'components', open: true, kids: ['Header.tsx', 'InvoiceList.tsx'] },
      { d: 'hooks', kids: [] },
      { d: 'lib', open: true, kids: ['money.ts', 'money.test.ts'] },
      { d: 'styles', kids: ['theme.css'] },
      'App.tsx',
    ] },
    'AGENTS.md',
    'package.json',
    'README.md',
  ],
};

const moneyDiff = {
  file: 'src/lib/money.ts',
  add: 4,
  del: 2,
  lines: [
    [' ', 1, 1, 'const fmt = new Intl.NumberFormat("en-US", {'],
    [' ', 2, 2, '  style: "currency",'],
    [' ', 3, 3, '  currency: "USD",'],
    [' ', 4, 4, '});'],
    [' ', 5, 5, ''],
    [' ', 6, 6, '/** Cents to a display string: 1250 -> "$12.50". */'],
    [' ', 7, 7, 'export function formatMoney(cents: number): string {'],
    ['-', 8, null, '  const sign = cents < 0 ? "-" : "";'],
    ['-', 9, null, '  return "$" + sign + Math.abs(cents / 100).toFixed(2);'],
    ['+', null, 8, '  if (!Number.isFinite(cents)) {'],
    ['+', null, 9, '    throw new RangeError(`not an amount: ${cents}`);'],
    ['+', null, 10, '  }'],
    ['+', null, 11, '  return fmt.format(cents / 100);'],
    [' ', 10, 12, '}'],
  ],
};

const headerDiff = {
  file: 'src/components/Header.tsx',
  add: 6,
  del: 1,
  lines: [
    [' ', 1, 1, 'import { Logo } from "./Logo";'],
    ['+', null, 2, 'import { useTheme } from "../hooks/useTheme";'],
    [' ', 2, 3, ''],
    [' ', 3, 4, 'export function Header() {'],
    ['+', null, 5, '  const { theme, toggle } = useTheme();'],
    [' ', 4, 6, '  return ('],
    [' ', 5, 7, '    <header className="header">'],
    [' ', 6, 8, '      <Logo />'],
    ['-', 7, null, '      <nav className="header-nav" />'],
    ['+', null, 9, '      <nav className="header-nav">'],
    ['+', null, 10, '        <button type="button" onClick={toggle} aria-pressed={theme === "dark"}>'],
    ['+', null, 11, '          {theme === "dark" ? "Light mode" : "Dark mode"}'],
    ['+', null, 12, '        </button>'],
    [' ', 8, 13, '    </header>'],
  ],
};

const themeHookDiff = {
  file: 'src/hooks/useTheme.ts',
  add: 15,
  del: 0,
  isNew: true,
  lines: [
    ['+', null, 1, 'import { useEffect, useState } from "react";'],
    ['+', null, 2, ''],
    ['+', null, 3, 'type Theme = "light" | "dark";'],
    ['+', null, 4, 'const saved = () => localStorage.getItem("theme") as Theme | null;'],
    ['+', null, 5, 'const system = (): Theme =>'],
    ['+', null, 6, '  matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";'],
    ['+', null, 7, ''],
    ['+', null, 8, 'export function useTheme() {'],
    ['+', null, 9, '  const [theme, setTheme] = useState<Theme>(() => saved() ?? system());'],
    ['+', null, 10, '  useEffect(() => {'],
    ['+', null, 11, '    document.documentElement.dataset.theme = theme;'],
    ['+', null, 12, '    localStorage.setItem("theme", theme);'],
    ['+', null, 13, '  }, [theme]);'],
    ['+', null, 14, '  return { theme, toggle: () => setTheme((t) => (t === "dark" ? "light" : "dark")) };'],
    ['+', null, 15, '}'],
  ],
};

const themeCssDiff = {
  file: 'src/styles/theme.css',
  add: 5,
  del: 0,
  lines: [
    [' ', 1, 1, ':root {'],
    [' ', 2, 2, '  --bg: #ffffff;'],
    [' ', 3, 3, '  --text: #14180f;'],
    [' ', 4, 4, '}'],
    ['+', null, 5, ''],
    ['+', null, 6, ':root[data-theme="dark"] {'],
    ['+', null, 7, '  --bg: #0d0f0c;'],
    ['+', null, 8, '  --text: #eff1ed;'],
    ['+', null, 9, '}'],
  ],
};

const totalsApiDiff = {
  file: 'src/api/invoices.ts',
  add: 7,
  del: 1,
  lines: [
    [' ', 12, 12, 'export async function listInvoices(db: Db): Promise<InvoiceList> {'],
    [' ', 13, 13, '  const rows = await db.invoices.findMany({ orderBy: { due: "asc" } });'],
    ['-', 14, null, '  return { invoices: rows };'],
    ['+', null, 14, '  const open = rows.filter((r) => !r.paidAt);'],
    ['+', null, 15, '  return {'],
    ['+', null, 16, '    invoices: rows,'],
    ['+', null, 17, '    totalCents: sum(rows),'],
    ['+', null, 18, '    openCents: sum(open),'],
    ['+', null, 19, '  };'],
    [' ', 15, 20, '}'],
    ['+', null, 21, 'const sum = (rows: Invoice[]) => rows.reduce((n, r) => n + r.amountCents, 0);'],
  ],
};

const invoicesFile = {
  file: 'src/api/invoices.ts',
  lines: [
    'import type { Db, Invoice, InvoiceList } from "./types";',
    '',
    '/** Marks one invoice as paid. The UI re-fetches the list afterwards. */',
    'export async function markPaid(db: Db, id: string): Promise<Invoice> {',
    '  return db.invoices.update({',
    '    where: { id },',
    '    data: { paidAt: new Date() },',
    '  });',
    '}',
    '',
    '/** Every invoice, soonest due first. */',
    'export async function listInvoices(db: Db): Promise<InvoiceList> {',
    '  const rows = await db.invoices.findMany({ orderBy: { due: "asc" } });',
    '  return { invoices: rows };',
    '}',
  ].map((t, i) => [' ', i + 1, i + 1, t]),
};

export const SCENARIOS = [
  {
    id: 'fix-test',
    label: 'Fix a failing test',
    mode: 'Agent',
    model: 'claude-sonnet-4-6',
    session: 'Fix the formatMoney test',
    steps: [
      { user: 'CI is red: the `formatMoney` test fails for negative amounts. Find out why and fix it.' },
      { tool: { icon: 'run', label: 'Run', detail: 'pnpm test money', meta: '1 failed' } },
      { term: [
        { t: '~/pocket-ledger on main › pnpm test money', c: 'cmd' },
        { t: ' FAIL  src/lib/money.test.ts > formats negative amounts', c: 'err' },
        { t: '   Expected: "-$12.50"', c: 'ok' },
        { t: '   Received: "$-12.50"', c: 'err' },
        { t: ' Tests  1 failed | 11 passed (12)', c: 'dim' },
      ] },
      { tool: { icon: 'read', label: 'Read', detail: 'src/lib/money.ts', meta: '10 lines' } },
      { open: { file: 'src/lib/money.ts', code: moneyDiff } },
      { tool: { icon: 'search', label: 'Search', detail: 'formatMoney(', meta: '4 results' } },
      { say: '`formatMoney` puts the dollar sign before the minus sign, so -1250 becomes **$-12.50**. The file already creates an `Intl.NumberFormat` for USD but never uses it. I\'ll use it: it places the sign correctly and keeps the thousands separators. I\'ll also reject `NaN` so a bad amount fails loudly instead of printing "$NaN".' },
      { ask: {
        title: 'Edit file',
        detail: 'src/lib/money.ts',
        diff: moneyDiff,
        approve: 'Approve edit',
        deny: 'Deny',
        onDeny: [{ say: 'Okay, I left `money.ts` as it was. If you would rather change the test\'s expectation, tell me and I\'ll do that instead.' }],
      } },
      { open: { diff: moneyDiff } },
      { tool: { icon: 'edit', label: 'Edit file', detail: 'src/lib/money.ts', meta: '+4 −2' } },
      { tool: { icon: 'run', label: 'Run', detail: 'pnpm test money', meta: '12 passed' } },
      { term: [
        { t: '~/pocket-ledger on main › pnpm test money', c: 'cmd' },
        { t: ' ✓ src/lib/money.test.ts (12 tests) 9ms', c: 'ok' },
        { t: ' Tests  12 passed (12)', c: 'ok' },
      ] },
      { say: 'Fixed. `formatMoney(-1250)` now returns **-$12.50**, and all 12 money tests pass. One file changed; review it below.' },
      { review: { files: [moneyDiff], summary: '1 file changed · tests pass' } },
    ],
  },
  {
    id: 'dark-mode',
    label: 'Add a dark mode toggle',
    mode: 'Agent',
    model: 'gpt-5.5',
    session: 'Dark mode toggle in the header',
    steps: [
      { user: 'Add a dark mode toggle to the header. Remember the choice between visits.' },
      { todos: ['Read the header and theme styles', 'Add a useTheme hook', 'Add the toggle button', 'Run the type check'] },
      { tool: { icon: 'read', label: 'Read', detail: 'src/components/Header.tsx', meta: '8 lines' } },
      { tool: { icon: 'read', label: 'Read', detail: 'src/styles/theme.css', meta: '4 lines' } },
      { tool: { icon: 'search', label: 'Search', detail: 'prefers-color-scheme', meta: 'no results' } },
      { say: 'There is no theme switching yet: `theme.css` only defines light colours. Plan: a small `useTheme` hook that starts from the saved choice (or the system setting), a dark palette keyed on `data-theme`, and a button in the header.' },
      { ask: {
        title: 'Create file',
        detail: 'src/hooks/useTheme.ts',
        diff: themeHookDiff,
        approve: 'Approve for this task',
        deny: 'Deny',
        onDeny: [{ say: 'Stopped before writing anything. Nothing in the project changed.' }],
      } },
      { open: { diff: themeHookDiff } },
      { tool: { icon: 'edit', label: 'Create file', detail: 'src/hooks/useTheme.ts', meta: '+15' } },
      { open: { diff: headerDiff } },
      { tool: { icon: 'edit', label: 'Edit file', detail: 'src/components/Header.tsx', meta: '+6 −1' } },
      { open: { diff: themeCssDiff } },
      { tool: { icon: 'edit', label: 'Edit file', detail: 'src/styles/theme.css', meta: '+5' } },
      { tool: { icon: 'run', label: 'Run', detail: 'pnpm check-types', meta: 'no errors' } },
      { term: [
        { t: '~/pocket-ledger on main › pnpm check-types', c: 'cmd' },
        { t: ' tsc --noEmit', c: 'dim' },
        { t: ' ✓ no type errors', c: 'ok' },
      ] },
      { say: 'Done. The header has a **Dark mode** button, the choice is saved in `localStorage`, and first-time visitors get their system setting. Three files changed; accept or reject each one.' },
      { review: { files: [themeHookDiff, headerDiff, themeCssDiff], summary: '3 files changed · type check passes' } },
    ],
  },
  {
    id: 'explain',
    label: 'Explain this codebase',
    mode: 'Ask',
    model: 'gemini-3.8-flash',
    session: 'How is this project organized?',
    steps: [
      { user: 'I\'m new here. How is this project organized, and where does an invoice get marked as paid?' },
      { tool: { icon: 'map', label: 'Project architecture', detail: 'pocket-ledger', meta: '3 layers · 41 files' } },
      { tool: { icon: 'search', label: 'Find references', detail: 'markPaid', meta: '3 results' } },
      { tool: { icon: 'read', label: 'Read', detail: 'src/api/invoices.ts', meta: '15 lines' } },
      { open: { file: 'src/api/invoices.ts', code: invoicesFile } },
      { say: 'Pocket Ledger is a React app with a thin API layer. Three layers, top to bottom:\n- **UI** in `src/components`: `InvoiceList.tsx` renders invoices and calls the API through `src/api`.\n- **API** in `src/api`: `invoices.ts` owns every database call. Nothing in the UI talks to the database directly.\n- **Shared helpers** in `src/lib`: `money.ts` formats amounts; both layers use it.\n\nAn invoice is marked paid in `markPaid()` in `src/api/invoices.ts`. It sets `paidAt`, and `InvoiceList` re-fetches after the call. The only callers are the **Mark paid** button and one test.\n\nGood first files to read: `AGENTS.md` (team conventions), then `src/api/invoices.ts`.' },
      { note: 'Ask mode is read-only. Nothing was edited and no command ran.' },
    ],
  },
  {
    id: 'multi-agent',
    label: 'Run a multi-agent refactor',
    mode: 'Agent',
    model: 'gpt-5.5',
    session: 'Move invoice totals into the API',
    mission: true,
    steps: [
      { user: 'Move the invoice totals out of the UI and into the API, with tests. Use the Architect, Backend, Frontend and Tester agents. Budget: $2.' },
      { tool: { icon: 'map', label: 'Project architecture', detail: 'pocket-ledger', meta: '3 layers' } },
      { tool: { icon: 'plan', label: 'Draft plan', detail: '4 subtasks', meta: 'waiting for you' } },
      { open: { board: true } },
      { board: { plan: [
        { id: 'arch', agent: 'Architect', model: 'gpt-5.5', task: 'Define the totals contract', deps: [] },
        { id: 'back', agent: 'Backend', model: 'claude-sonnet-4-6', task: 'Return totals from listInvoices', deps: ['arch'] },
        { id: 'front', agent: 'Frontend', model: 'gemini-3.8-flash', task: 'Show totals from the API', deps: ['arch'] },
        { id: 'test', agent: 'Tester', model: 'qwen3-coder · Ollama', task: 'Cover the totals with tests', deps: ['back'] },
      ] } },
      { say: 'Here is the plan. The Backend and Frontend agents can work at the same time once the contract is set; the Tester follows the Backend. Each agent works in its own isolated copy, so nothing touches your project until you accept the merged result.' },
      { ask: {
        title: 'Review the plan',
        detail: '4 agents · budget $2.00',
        approve: 'Start plan',
        deny: 'Cancel',
        onDeny: [{ say: 'Plan cancelled. No agent started and nothing was spent.' }],
      } },
      { board: { agent: 'arch', state: 'running', step: 'Reading src/api and src/components' } },
      { wait: 900 },
      { board: { agent: 'arch', state: 'done', step: 'Contract: totalCents and openCents on InvoiceList' } },
      { board: { feed: 'Architect → all: listInvoices returns totalCents and openCents (integers, cents).' } },
      { board: { agent: 'back', state: 'running', step: 'Editing src/api/invoices.ts' } },
      { board: { agent: 'front', state: 'running', step: 'Editing src/components/InvoiceList.tsx' } },
      { wait: 700 },
      { board: { feed: 'Frontend → Backend: is openCents included when every invoice is paid?' } },
      { board: { feed: 'Backend → Frontend: yes, it is 0 then. Never missing.' } },
      { wait: 600 },
      { board: { agent: 'back', state: 'done', step: '+7 −1 in src/api/invoices.ts' } },
      { board: { agent: 'test', state: 'running', step: 'Writing src/api/invoices.test.ts' } },
      { board: { agent: 'front', state: 'done', step: '+4 −11 in src/components/InvoiceList.tsx' } },
      { board: { agent: 'test', state: 'ask', step: 'Wants to run: pnpm test invoices' } },
      { ask: {
        title: 'Tester wants to run a command',
        detail: 'pnpm test invoices',
        approve: 'Approve',
        deny: 'Deny',
        onDeny: [
          { board: { agent: 'test', state: 'failed', step: 'Stopped: command denied' } },
          { say: 'The Tester stopped without running tests. The other agents\' work is kept in their copies; you can re-run the Tester or finish without it.' },
        ],
      } },
      { board: { agent: 'test', state: 'running', step: 'Running pnpm test invoices' } },
      { wait: 700 },
      { board: { agent: 'test', state: 'done', step: '4 tests added · 16 passed' } },
      { tool: { icon: 'run', label: 'Merge and check', detail: '3 copies · no overlaps', meta: 'checks pass' } },
      { term: [
        { t: 'merged copy › pnpm check-types', c: 'cmd' },
        { t: ' ✓ no type errors', c: 'ok' },
        { t: 'merged copy › pnpm test', c: 'cmd' },
        { t: ' Tests  38 passed (38)', c: 'ok' },
      ] },
      { open: { diff: totalsApiDiff } },
      { say: 'All four agents finished. Their work merged cleanly, and the type check and all 38 tests pass in the merged copy. The run used **$0.41** of the $2 budget (simulated). Review the combined changes before they reach your project.' },
      { review: { files: [totalsApiDiff, { file: 'src/components/InvoiceList.tsx', add: 4, del: 11 }, { file: 'src/api/invoices.test.ts', add: 38, del: 0, isNew: true }], summary: '3 files from 3 agents · checks pass', apply: 'Apply to project' } },
    ],
  },
];
