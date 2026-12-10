// Shared by the page markup (build time) and the role picker (browser).
// Costs are relative example weights, not provider prices.
export const TIERS = [
  { id: 'frontier', name: 'Frontier', cost: 10 },
  { id: 'balanced', name: 'Balanced', cost: 4 },
  { id: 'fast', name: 'Fast', cost: 1 },
  { id: 'local', name: 'Local', cost: 0 },
];

// weight = the role's share of the work in a typical task
export const ROLES = [
  { id: 'planner', name: 'Planner', job: 'Splits the task into steps', weight: 1, tier: 'balanced' },
  { id: 'coder', name: 'Coder', job: 'Writes and edits the code', weight: 4, tier: 'frontier' },
  { id: 'reviewer', name: 'Reviewer', job: 'Reads every diff', weight: 2, tier: 'balanced' },
  { id: 'tester', name: 'Tester', job: 'Writes and runs tests', weight: 2, tier: 'fast' },
  { id: 'writer', name: 'Writer', job: 'Docs and PR notes', weight: 1, tier: 'fast' },
];

export const defaults = () => Object.fromEntries(ROLES.map((r) => [r.id, r.tier]));

/** choice: { [roleId]: tierId } → credits spent vs. every role on the top tier */
export function credits(choice) {
  const cost = (id) => TIERS.find((t) => t.id === id)?.cost ?? 0;
  const top = Math.max(...TIERS.map((t) => t.cost));
  const baseline = ROLES.reduce((s, r) => s + r.weight * top, 0);
  const spent = ROLES.reduce((s, r) => s + r.weight * cost(choice[r.id]), 0);
  return { baseline, spent, saved: Math.round((1 - spent / baseline) * 100) };
}
