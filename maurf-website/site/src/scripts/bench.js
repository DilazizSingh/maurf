// Home: the firmware bench. A scripted Verify → Upload → Serial Monitor run that crashes, is decoded, asked about
// and fixed after the visitor approves the upload. No hardware, no network: every line is written here.
const VERIFY = ['Compiling sketch for ESP32 Dev Module…', 'Linking firmware.elf…', 'Flash: 912 KB of 1.25 MB (71%). RAM: 44 KB of 320 KB (13%).'];
const UPLOAD = ['Connecting to ESP32 on COM3…', 'Writing at 0x00010000… (38%)', 'Writing at 0x000d4000… (100%)', 'Hard resetting via RTS pin.'];
const CRASH = ["Guru Meditation Error: Core 1 panic'ed (LoadProhibited).", 'Backtrace: 0x400d1a2c:0x3ffb1f80 0x400d0f41:0x3ffb1fa0'];
const KEEP = 7; // serial lines on screen
const POINTS = 40; // plotter samples on screen

export function bench() {
  const root = document.querySelector('[data-bench]');
  if (!root) return;
  const motion = document.documentElement.classList.contains('motion');
  const $ = (s) => root.querySelector(s);
  const segs = [...root.querySelectorAll('[data-crawl] i')];
  const log = $('[data-log]');
  const plot = $('[data-plot]');
  const status = $('[data-status]');
  const ai = $('[data-ai]');
  const answer = $('[data-answer]');
  const ask = $('[data-act="ask"]');
  let run = 0; // each press starts a new run; older runs stop at their next step
  let temps = [];

  const wait = (ms) => new Promise((r) => setTimeout(r, motion ? ms : 0));
  const say = (text) => (status.textContent = text);
  // The Crawl: done segments filled, the head ticks while working, coral when it needs you.
  const crawl = (done, state = 'work') => segs.forEach((s, i) => {
    const head = i === segs.length - 1;
    s.classList.toggle('on', head ? state === 'done' : i < done);
    s.classList.toggle('tick', head && state === 'work');
    s.classList.toggle('ask', head && state === 'ask');
  });
  const line = (text, cls) => {
    const li = document.createElement('li');
    li.textContent = text;
    if (cls) li.className = cls;
    log.append(li);
    while (log.children.length > KEEP) log.firstElementChild.remove();
  };
  // Like the Serial Plotter: the first readings spread across the width, then it scrolls.
  const draw = () => {
    const span = Math.max(Math.min(temps.length, POINTS) - 1, 1);
    plot.setAttribute('points', temps.map((t, i) => `${(i * 300) / span},${(110 - ((t - 19) / 6) * 100).toFixed(1)}`).join(' '));
  };

  async function steps(lines, from, id) {
    for (const [i, text] of lines.entries()) {
      line(text, 'dim');
      crawl(from + i + 1);
      await wait(520);
      if (id !== run) return false;
    }
    return true;
  }

  async function start(upload, fixed = false) {
    const id = ++run;
    ai.hidden = true;
    answer.hidden = true;
    ask.hidden = false;
    log.replaceChildren();
    if (!fixed) { temps = []; draw(); }
    say('Compiling…');
    crawl(0);
    if (!(await steps(VERIFY, 0, id))) return;
    if (!upload) {
      crawl(segs.length, 'done');
      return say('Verified. Fits with room to spare. Press Upload to flash it.');
    }
    say('Uploading to COM3…');
    if (!(await steps(UPLOAD.slice(0, 2), 3, id))) return;
    for (const text of UPLOAD.slice(2)) { line(text, 'dim'); await wait(420); if (id !== run) return; }
    say(fixed ? 'Uploaded the fix. Monitoring COM3.' : 'Uploaded. Monitoring COM3.');
    crawl(segs.length, 'done');
    for (let n = 0; n < (fixed ? 26 : 14); n++) {
      const t = 22 + Math.sin((temps.length + n) / 2.6) * 1.6 + Math.random() * 0.4;
      line(`temp:${t.toFixed(1)} hum:${(41 + Math.random() * 3).toFixed(0)}`);
      temps = [...temps, t].slice(-POINTS);
      draw();
      await wait(320);
      if (id !== run) return;
    }
    if (fixed) return say('Running clean. No crash after the fix.');
    CRASH.forEach((text) => line(text, 'crash'));
    crawl(segs.length - 1, 'ask');
    say('The board crashed. Maurf decoded it: readSensor(), line 42.');
    ai.hidden = false;
  }

  root.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'verify' || act === 'upload') start(act === 'upload');
    if (act === 'ask') {
      const id = run;
      ask.hidden = true;
      say('Agent is reading the crash, the sketch and the board…');
      crawl(2);
      await wait(900);
      if (id !== run) return;
      answer.hidden = false;
      crawl(segs.length - 1, 'ask');
      say('The agent has a fix and needs your OK to upload it.');
      answer.querySelector('[data-act="approve"]').focus({ preventScroll: true });
    }
    if (act === 'approve') start(true, true);
  });

  // Plays once by itself when it comes into view; after that the visitor drives it.
  new IntersectionObserver(([entry], io) => {
    if (!entry.isIntersecting) return;
    io.disconnect();
    if (!run) start(true);
  }, { threshold: 0.45 }).observe(root);
}
