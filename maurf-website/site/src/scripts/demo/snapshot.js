// The demo frozen at its first "needs you" moment, rendered at build time. It is what visitors see
// before the script loads, without JavaScript, and as the preview on the home page.
import { agentMsg, askCard, board, code, diff, md, noteMsg, session, tab, termLines, todos, toolRow, userMsg } from './render.js';

export function snapshot(sc) {
  const chat = [];
  let editor = '';
  let tabs = '';
  let term = '';
  let plan = null;
  const agents = {};
  const feed = [];
  let state = 'running';

  for (const st of sc.steps) {
    if (st.user) chat.push(userMsg(st.user));
    else if (st.say) chat.push(agentMsg(md(st.say)));
    else if (st.tool) chat.push(toolRow(st.tool));
    else if (st.todos) chat.push(todos(st.todos, 1));
    else if (st.note) chat.push(noteMsg(st.note));
    else if (st.term) term = termLines(st.term);
    else if (st.open?.file) { tabs = tab(st.open.file.split('/').pop(), 'file', true); editor = code(st.open.code); }
    else if (st.open?.diff) { tabs = tab(st.open.diff.file.split('/').pop(), 'diff', true); editor = diff(st.open.diff); }
    else if (st.open?.board) tabs = tab('Mission Control', 'board', true);
    else if (st.board?.plan) plan = st.board.plan;
    else if (st.board?.agent) agents[st.board.agent] = st.board;
    else if (st.board?.feed) feed.push(st.board.feed);
    else if (st.ask) { chat.push(askCard(st.ask)); state = 'ask'; break; }
  }
  if (plan) editor = board(plan, agents, feed);
  return { chat: chat.join(''), editor, tabs, term, sessions: session(sc.session, sc.model, state) };
}
