// The six blocks of the "How it works" journey, in order. Edit a stage here and the block, its faces and its panel follow.
// front / face / side: block surfaces (d1, d2 = the two cube tones of the current theme, --cube-1 and --cube-2; lime; white).
// front shows first, face is revealed by the flip.
// tier: the role's default model tier from credits.js, so this section and the picker never disagree. null = a human step.
import { ROLES } from './credits.js';

const tier = (id) => ROLES.find((r) => r.id === id).tier;

export const STAGES = [
  {
    id: 'task', name: 'Task', glyph: 'prompt', front: 'd1', face: 'white', side: 'lime', tier: null,
    does: 'The starting point. You describe what you want done, in plain words.',
    gets: 'What you type', gives: 'One task brief',
    model: 'No model here. This step is yours.',
  },
  {
    id: 'planner', name: 'Planner', glyph: 'branch', front: 'd2', face: 'd1', side: 'white', tier: tier('planner'),
    does: 'Breaks the task into small steps, works out what depends on what, and picks the role and model for each step.',
    gets: 'The task brief and your repo', gives: 'Ordered steps, one role each',
    model: 'Planning needs careful reasoning, not a big bill. A balanced model does it well.',
  },
  {
    id: 'coder', name: 'Coder', glyph: 'braces', front: 'd1', face: 'lime', side: 'white', tier: tier('coder'),
    does: 'Writes and edits the code, one planned step at a time.',
    gets: 'One step and the files it touches', gives: 'Code changes, as diffs',
    model: 'The hardest part of the job, so it gets your strongest coding model. This is where premium credits go.',
  },
  {
    id: 'reviewer', name: 'Reviewer', glyph: 'lens', front: 'd2', face: 'white', side: 'lime', tier: tier('reviewer'),
    does: 'Reads every diff, finds mistakes, checks code quality and suggests improvements.',
    gets: 'The diffs and the plan', gives: 'Fixes, comments or a pass',
    model: 'Reading costs less than writing. A balanced model works, and a different provider than the Coder gives a second opinion.',
  },
  {
    id: 'tester', name: 'Tester', glyph: 'check', front: 'd1', face: 'd2', side: 'lime', tier: tier('tester'),
    does: 'Runs the right tests, checks the change works and flags anything that broke.',
    gets: 'The reviewed changes', gives: 'Test results and regressions',
    model: 'Most of the job is running commands and reading output. A fast, low-cost model keeps up.',
  },
  {
    id: 'ship', name: 'Ship', glyph: 'ship', front: 'd2', face: 'lime', side: 'white', tier: null,
    does: 'The finished work comes back to you. You read the changes and accept or reject them before they land.',
    gets: 'Reviewed, tested diffs', gives: 'Changes in your branch',
    model: 'No model here. Nothing lands until you approve it.',
  },
];
