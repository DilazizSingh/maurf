// Plays a scripted scenario inside a DemoWindow. Loaded on demand (see DemoWindow.astro), so it costs
// nothing until the demo is on screen. Streams at most one DOM update per animation frame.
import { SCENARIOS } from './scenarios.js';
import { agentMsg, askCard, board, code, diff, md, noteMsg, review, session, tab, termLines, todos, toolRow, userMsg } from './render.js';

const STOP = Symbol('stop');
const frame = () => new Promise((r) => requestAnimationFrame(r));

const OUTCOME = {
  approve: 'Approved',
  deny: 'Denied',
  accept: 'Accepted. The changes are in your working tree, and every step has a checkpoint you can restore.',
  apply: 'Applied to your project. The checks ran again there and passed.',
  reject: 'Rejected. Your project is exactly as it was before the task.',
};

export function start(root, first = SCENARIOS[0].id) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (s) => root.querySelector(s);
  const ui = {
    chat: $('[data-chat]'),
    editor: $('[data-editor]'),
    tabs: $('[data-tabs]'),
    term: $('[data-term]'),
    sessions: $('[data-sessions]'),
    model: $('[data-model]'),
    prompt: $('[data-prompt]'),
    live: $('[data-live]'),
    restart: $('[data-restart]'),
  };
  const picks = [...root.querySelectorAll('[data-scenario]')];
  const modes = [...root.querySelectorAll('[data-mode-pill]')];
  const views = [...root.querySelectorAll('[data-view-btn]')];
  let token = 0;
  let current = first;

  const alive = (t) => {
    if (t !== token) throw STOP;
  };
  const wait = async (ms, t) => {
    await new Promise((r) => setTimeout(r, reduce ? Math.min(ms, 150) : ms));
    alive(t);
  };
  const say = (msg) => {
    ui.live.textContent = msg;
  };
  const bottom = () => {
    ui.chat.scrollTop = ui.chat.scrollHeight;
  };
  const add = (html) => {
    ui.chat.insertAdjacentHTML('beforeend', html);
    bottom();
    return ui.chat.lastElementChild;
  };
  const flag = (view) => {
    if (root.dataset.view !== view) root.querySelector(`[data-view-btn="${view}"]`)?.setAttribute('data-new', '');
  };

  async function stream(el, text, t) {
    if (reduce) {
      el.innerHTML = md(text);
      bottom();
      return;
    }
    for (let i = 0; i < text.length; ) {
      i = Math.min(text.length, i + 4);
      el.innerHTML = md(text.slice(0, i));
      bottom();
      await frame();
      alive(t);
    }
  }

  async function type(text, t) {
    const plain = text.replace(/`/g, '');
    if (!reduce) {
      for (let i = 0; i <= plain.length; i += 3) {
        ui.prompt.textContent = plain.slice(0, i);
        await frame();
        alive(t);
      }
    }
    ui.prompt.textContent = '';
  }

  /** Resolves with the action of the button the visitor pressed inside `card`. */
  function decide(card, t) {
    const hadFocus = root.contains(document.activeElement);
    const btns = [...card.querySelectorAll('[data-act]')];
    if (hadFocus) card.querySelector('.is-primary')?.focus({ preventScroll: true });
    return new Promise((resolve, reject) => {
      const stop = setInterval(() => {
        if (t !== token) {
          clearInterval(stop);
          reject(STOP);
        }
      }, 200);
      for (const b of btns) {
        b.addEventListener('click', () => {
          clearInterval(stop);
          for (const x of btns) x.disabled = true;
          if (hadFocus) ui.chat.focus({ preventScroll: true }); // the pressed button is gone: keep focus in the demo
          resolve(b.dataset.act);
        }, { once: true });
      }
    });
  }

  function setSession(sc, state) {
    ui.sessions.innerHTML = session(sc.session, sc.model, state);
  }

  async function play(id) {
    const t = ++token;
    current = id;
    const sc = SCENARIOS.find((s) => s.id === id);
    for (const p of picks) p.setAttribute('aria-pressed', String(p.dataset.scenario === id));
    for (const m of modes) m.classList.toggle('is-on', m.dataset.modePill === sc.mode);
    for (const v of views) v.removeAttribute('data-new');
    ui.model.textContent = sc.model;
    ui.chat.innerHTML = '';
    ui.editor.innerHTML = '<p class="mf-empty">No file open</p>';
    ui.tabs.innerHTML = '';
    ui.term.innerHTML = '';
    setSession(sc, 'running');
    say(`Playing: ${sc.label}. ${sc.mode} mode, ${sc.model}.`);

    const planState = { plan: null, agents: {}, feed: [], visible: false };
    const drawBoard = () => {
      if (planState.visible) ui.editor.innerHTML = board(planState.plan ?? [], planState.agents, planState.feed);
    };

    try {
      await run(sc.steps, t, planState, drawBoard, sc);
      setSession(sc, 'done');
      say(`Finished: ${sc.label}. Pick another task or press Restart.`);
    } catch (e) {
      if (e !== STOP) throw e;
    }
  }

  async function run(steps, t, planState, drawBoard, sc) {
    for (const st of steps) {
      if (st.wait) await wait(st.wait, t);
      else if (st.user) {
        await type(st.user, t);
        add(userMsg(st.user));
        await wait(500, t);
      } else if (st.say) {
        const el = add(agentMsg());
        await stream(el, st.say, t);
        await wait(450, t);
      } else if (st.note) {
        add(noteMsg(st.note));
        say(st.note);
      } else if (st.tool) {
        const row = add(toolRow(st.tool, 'run'));
        await wait(650, t);
        row.dataset.state = 'done';
        say(`${st.tool.label} ${st.tool.detail}: ${st.tool.meta}`);
        await wait(250, t);
      } else if (st.todos) {
        const el = add(todos(st.todos, 0));
        el.querySelector('li')?.setAttribute('data-done', 'true');
        await wait(400, t);
      } else if (st.term) {
        ui.term.innerHTML = '';
        for (const line of st.term) {
          ui.term.insertAdjacentHTML('beforeend', termLines([line]));
          await wait(180, t);
        }
        flag('term');
      } else if (st.open) {
        planState.visible = !!st.open.board;
        const label = st.open.board ? 'Mission Control' : (st.open.file ?? st.open.diff.file).split('/').pop();
        const kind = st.open.board ? 'board' : st.open.diff ? 'diff' : 'file';
        for (const el of ui.tabs.children) el.classList.remove('is-active');
        const existing = [...ui.tabs.children].find((el) => el.textContent.startsWith(label));
        if (existing) existing.classList.add('is-active');
        else ui.tabs.insertAdjacentHTML('beforeend', tab(label, kind, true));
        if (st.open.board) drawBoard();
        else ui.editor.innerHTML = st.open.diff ? diff(st.open.diff) : code(st.open.code);
        ui.editor.scrollTop = 0;
        flag('editor');
        await wait(350, t);
      } else if (st.board) {
        if (st.board.plan) planState.plan = st.board.plan;
        else if (st.board.agent) planState.agents[st.board.agent] = st.board;
        else if (st.board.feed) planState.feed.push(st.board.feed);
        drawBoard();
        if (st.board.agent) say(`${planState.plan.find((p) => p.id === st.board.agent).agent}: ${st.board.step}`);
        await wait(st.board.feed ? 700 : 450, t);
      } else if (st.ask) {
        setSession(sc, 'ask');
        const card = add(askCard(st.ask, { live: true }));
        say(`Needs your approval: ${st.ask.title} ${st.ask.detail}. Choose ${st.ask.approve} or ${st.ask.deny}.`);
        const act = await decide(card, t);
        card.dataset.result = act;
        card.querySelector('.mf-badge').textContent = OUTCOME[act];
        setSession(sc, 'running');
        if (act === 'deny') {
          await run(st.ask.onDeny ?? [], t, planState, drawBoard, sc);
          return;
        }
        await wait(300, t);
      } else if (st.review) {
        const card = add(review(st.review, { live: true }));
        say('Review the changes: accept or reject them.');
        const act = await decide(card, t);
        card.dataset.result = act;
        const text = act === 'accept' ? (st.review.apply ? OUTCOME.apply : OUTCOME.accept) : OUTCOME.reject;
        add(noteMsg(text));
        say(text);
      }
    }
  }

  for (const p of picks) p.addEventListener('click', () => play(p.dataset.scenario));
  ui.restart?.addEventListener('click', () => play(current));
  for (const v of views) {
    v.addEventListener('click', () => {
      root.dataset.view = v.dataset.viewBtn;
      for (const x of views) x.setAttribute('aria-pressed', String(x === v));
      v.removeAttribute('data-new');
    });
  }
  root.dataset.ready = 'true';
  play(first);
}
