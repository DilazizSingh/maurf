// Pure HTML builders for the demo. The browser engine and the build-time preview both use them,
// so the static snapshot and the live demo can never look different.

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Tiny markdown: paragraphs, "- " bullets, **bold**, `code`. Input is trusted scenario text. */
export function md(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
  return text
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split('\n');
      const items = lines.filter((l) => l.startsWith('- '));
      const head = lines.filter((l) => !l.startsWith('- '));
      return (
        (head.length ? `<p>${head.map(inline).join('<br>')}</p>` : '') +
        (items.length ? `<ul>${items.map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>` : '')
      );
    })
    .join('');
}

const ICONS = {
  read: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4M10 12h5M10 15.5h5"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  run: '<path d="m5 7 5 5-5 5M12 17h7"/>',
  edit: '<path d="M14.5 5.5l4 4L9 19H5v-4z"/>',
  map: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M7.5 8 11 16M16.5 8 13 16"/>',
  plan: '<path d="M5 6h14M5 12h9M5 18h11"/>',
  file: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4"/>',
  folder: '<path d="M3.5 6.5h6l2 2h9v10h-17z"/>',
  board: '<rect x="3.5" y="4.5" width="7" height="15" rx="1.5"/><rect x="13.5" y="4.5" width="7" height="9" rx="1.5"/>',
};
export const icon = (name, cls = '') =>
  `<svg class="mf-ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;

export const userMsg = (text) => `<div class="mf-msg mf-user">${md(text)}</div>`;
export const agentMsg = (html = '') => `<div class="mf-msg mf-agent">${html}</div>`;
export const noteMsg = (text) => `<p class="mf-note">${esc(text)}</p>`;

/** One step of the Crawl: state is done | run | ask | fail. */
export const toolRow = ({ icon: ic, label, detail, meta }, state = 'done') =>
  `<div class="mf-tool" data-state="${state}"><span class="mf-seg" aria-hidden="true"></span>${icon(ic)}<span class="mf-tool-text"><b>${esc(label)}</b> <code>${esc(detail)}</code></span><span class="mf-tool-meta">${esc(meta ?? '')}</span></div>`;

export const todos = (items, done = 0) =>
  `<ul class="mf-todos" aria-label="Agent todo list">${items.map((t, i) => `<li data-done="${i < done}">${esc(t)}</li>`).join('')}</ul>`;

const counts = (f) => `<span class="mf-add">+${f.add ?? 0}</span>${f.del ? ` <span class="mf-del">−${f.del}</span>` : ''}`;

/** Diff lines: [type, oldNo, newNo, text]. mini = the compact card version in chat. */
export function diff(d, { mini = false } = {}) {
  const lines = mini ? d.lines.filter((l) => l[0] !== ' ') : d.lines;
  return `<div class="mf-diff${mini ? ' is-mini' : ''}" role="group" aria-label="Changes in ${esc(d.file)}">${lines
    .map(([t, a, b, text]) => {
      const kind = t === '+' ? 'add' : t === '-' ? 'del' : 'ctx';
      const sr = t === '+' ? 'added: ' : t === '-' ? 'removed: ' : '';
      return `<div class="mf-line" data-k="${kind}">${mini ? '' : `<span class="mf-ln">${a ?? ''}</span><span class="mf-ln">${b ?? ''}</span>`}<span class="mf-sign" aria-hidden="true">${t === ' ' ? '' : t === '-' ? '−' : '+'}</span><span class="mf-code"><span class="sr-only">${sr}</span>${esc(text) || ' '}</span></div>`;
    })
    .join('')}</div>`;
}

/** A file as it is on disk (before the diff applies). */
export function code(d) {
  const lines = d.lines.filter((l) => l[0] !== '+');
  return `<div class="mf-diff" role="group" aria-label="${esc(d.file)}">${lines
    .map(([, a, , text]) => `<div class="mf-line" data-k="ctx"><span class="mf-ln">${a ?? ''}</span><span class="mf-code">${esc(text) || ' '}</span></div>`)
    .join('')}</div>`;
}

/** The "needs you" card. Buttons are wired by the engine; in the static preview they are disabled. */
export function askCard(a, { live = false } = {}) {
  const dis = live ? '' : ' disabled';
  return `<div class="mf-ask" role="group" aria-label="${esc(a.title)}: needs your approval">
  <div class="mf-ask-head"><span class="mf-badge">Needs approval</span><span class="mf-ask-title">${esc(a.title)} <code>${esc(a.detail)}</code></span>${a.diff ? `<span class="mf-tool-meta">${counts(a.diff)}</span>` : ''}</div>
  ${a.diff ? diff(a.diff, { mini: true }) : ''}
  <div class="mf-ask-actions"><button type="button" class="mf-btn" data-act="deny"${dis}>${esc(a.deny)}</button><button type="button" class="mf-btn is-primary" data-act="approve"${dis}>${esc(a.approve)}</button></div>
</div>`;
}

export function review(r, { live = false } = {}) {
  const dis = live ? '' : ' disabled';
  return `<div class="mf-review" role="group" aria-label="Review changes">
  <div class="mf-review-head"><b>Review changes</b><span class="mf-tool-meta">${esc(r.summary)}</span></div>
  <ul class="mf-files">${r.files.map((f) => `<li>${icon('file')}<code>${esc(f.file)}</code>${f.isNew ? '<span class="mf-new">new</span>' : ''}<span class="mf-tool-meta">${counts(f)}</span></li>`).join('')}</ul>
  <div class="mf-ask-actions"><button type="button" class="mf-btn" data-act="reject"${dis}>Reject all</button><button type="button" class="mf-btn is-primary" data-act="accept"${dis}>${esc(r.apply ?? 'Accept all')}</button></div>
</div>`;
}

export function tree(nodes, depth = 0) {
  return nodes
    .map((n) => {
      if (typeof n === 'string') return `<li style="--d:${depth}">${icon('file')}<span>${esc(n)}</span></li>`;
      return `<li style="--d:${depth}" class="is-dir">${icon('folder')}<span>${esc(n.d)}</span></li>${n.open ? tree(n.kids, depth + 1) : ''}`;
    })
    .join('');
}

const STATE_LABEL = { pending: 'Waiting', running: 'Working', ask: 'Needs you', done: 'Done', failed: 'Stopped' };

/** Mission Control: one card per subtask with its own Crawl. */
export function board(plan, agents = {}, feed = []) {
  return `<div class="mf-board">
  <div class="mf-board-head"><b>Mission Control</b><span class="mf-tool-meta">Each agent works in an isolated copy</span></div>
  <ol class="mf-cards">${plan
    .map((p) => {
      const a = agents[p.id] ?? { state: 'pending', step: p.deps.length ? `Waits for ${p.deps.map((d) => plan.find((x) => x.id === d)?.agent).join(', ')}` : 'Ready' };
      return `<li class="mf-card" data-id="${p.id}" data-state="${a.state}">
    <div class="mf-card-top"><b>${esc(p.agent)}</b><span class="mf-chip">${esc(p.model)}</span></div>
    <p class="mf-card-task">${esc(p.task)}</p>
    <div class="mf-card-foot"><span class="mf-crawl" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span class="mf-card-state">${STATE_LABEL[a.state]}</span></div>
    <p class="mf-card-step">${esc(a.step)}</p>
  </li>`;
    })
    .join('')}</ol>
  <div class="mf-feed" aria-label="Messages between agents">${feed.map((f) => `<p>${esc(f)}</p>`).join('')}</div>
</div>`;
}

export const tab = (label, kind, active) =>
  `<span class="mf-tab${active ? ' is-active' : ''}" data-kind="${kind}">${icon(kind === 'board' ? 'board' : 'file')}${esc(label)}${kind === 'diff' ? '<em>AI diff</em>' : ''}</span>`;

export const termLines = (lines) => lines.map((l) => `<div data-c="${l.c ?? ''}">${esc(l.t)}</div>`).join('');

export const session = (title, model, state) =>
  `<div class="mf-session" data-state="${state}"><span class="mf-crawl" aria-hidden="true"><i></i><i></i><i></i></span><span><b>${esc(title)}</b><small>Maurf agent · ${esc(model)}</small></span><span class="mf-session-state">${STATE_LABEL[state] ?? ''}</span></div>`;
