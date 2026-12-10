// How it works: the caterpillar hops from block to block as each one scrolls into view, every block flips to show
// its role, and hovering or clicking a block opens its sheet. On touch and narrow screens the caterpillar then hops
// over to the block you opened. All motion is Web Animations on transform and opacity, so it runs on
// the compositor; layout is read once per hop and on resize, never per frame.
const root = document.querySelector('[data-journey]');
if (root) journey(root);

function journey(root) {
  const motion = document.documentElement.classList.contains('motion');
  const $$ = (s, r = root) => [...r.querySelectorAll(s)];
  const stages = $$('.jr-stage');
  const blocks = stages.map((s) => s.querySelector('.jr-block'));
  const perches = stages.map((s) => s.querySelector('.jr-perch'));
  const trail = $$('.jr-trail path');
  const cat = root.querySelector('.cat');
  const [arc, dir, body] = ['.cat-arc', '.cat-dir', '.cat-body'].map((s) => cat.querySelector(s));
  const last = stages.length - 1;

  let shown = -1; // last block revealed
  let reached = -1; // furthest block scrolled into view (or clicked)
  let wanted = -1; // block to open as soon as it is revealed
  let busy = false;
  let facing = 1;
  let perch = 0; // block the caterpillar sits on
  let target = -1; // block it should move to once the reveal is over

  const done = (a) => a.finished.catch(() => {});
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const at = (el, box) => { const r = el.getBoundingClientRect(); return [r.left - box.left, r.top - box.top]; };
  // Hop height above the straight line: at least 48px, less on small blocks so the hop stays clear of the text above.
  const bump = (a, b) => Math.min(150, Math.max(Math.min(48, blocks[0].offsetWidth * 0.4), Math.abs(b[0] - a[0]) * 0.18));
  const OUT = 'cubic-bezier(.33,.67,.67,1)'; // quadratic ease out/in: together they make an exact parabola
  const IN = 'cubic-bezier(.33,0,.67,.33)';

  // ---- Open / close: one sheet at a time ----
  const open = (i) => stages.forEach((s, k) => {
    s.classList.toggle('is-open', k === i);
    blocks[k].setAttribute('aria-expanded', String(k === i));
  });
  // Wide screens with a mouse: the sheet follows the pointer. A short grace period lets it cross the gap to the sheet.
  const wide = matchMedia('(min-width: 900px) and (hover: hover) and (pointer: fine)');
  let hovered = -1;
  let linger = 0;
  const leave = () => {
    clearTimeout(linger);
    linger = setTimeout(() => { hovered = -1; open(-1); }, 180);
  };
  root.addEventListener('pointerover', (e) => {
    if (!wide.matches) return;
    const i = stages.indexOf(e.target.closest('.jr-block, .jr-panel')?.parentElement);
    if (i < 0 || i > shown) return leave();
    clearTimeout(linger);
    if (i !== hovered) { hovered = i; open(i); }
  });
  root.addEventListener('pointerleave', () => wide.matches && leave());

  root.addEventListener('click', (e) => {
    const i = blocks.indexOf(e.target.closest('.jr-block'));
    if (i < 0) return;
    if (i <= shown) {
      const next = stages[i].classList.contains('is-open') && i !== hovered ? -1 : i; // a click never shuts a hovered sheet
      open(next);
      if (next >= 0 && !wide.matches) follow(next);
      return;
    }
    wanted = i; // not revealed yet: call the caterpillar over, then open
    reached = Math.max(reached, i);
    run();
  });
  root.addEventListener('keydown', (e) => {
    const i = stages.findIndex((s) => s.classList.contains('is-open'));
    if (e.key !== 'Escape' || i < 0) return;
    open(-1);
    blocks[i].focus();
  });

  // ---- Trail: the same parabola the hop flies, as a quadratic curve ----
  const paint = () => trail.forEach((p, k) => {
    p.classList.toggle('is-done', k < shown);
    p.classList.toggle('is-next', k === shown);
  });
  let raf = 0;
  const measure = () => {
    const box = root.getBoundingClientRect();
    const pts = perches.map((p) => at(p, box));
    trail.forEach((p, k) => {
      const [a, b] = [pts[k], pts[k + 1]];
      const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2 - 2 * bump(a, b);
      p.setAttribute('d', `M${a[0].toFixed(1)} ${a[1].toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)}`);
    });
  };
  new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measure); }).observe(root);

  if (!motion) {
    // Reduced motion: the journey is already over. Every role shows, the caterpillar waits on Ship.
    stages.forEach((s) => s.classList.add('is-revealed'));
    shown = reached = perch = last;
    perches[last].append(cat);
    paint();
    return;
  }

  // Idle body wave only while the section is on screen.
  new IntersectionObserver(([e]) => root.classList.toggle('is-live', e.isIntersecting)).observe(root);

  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) reached = Math.max(reached, blocks.indexOf(e.target));
    run();
  }, { rootMargin: '0px 0px -22% 0px', threshold: 0.55 });
  blocks.forEach((b) => seen.observe(b));

  async function run() {
    if (busy) return;
    busy = true;
    while (shown < reached) {
      const i = shown + 1;
      const rate = reached > i || wanted >= i ? 1.7 : 1; // catching up after a fast scroll or a click
      if (i > 0) await hop(i - 1, i, rate);
      await flip(i, rate);
      shown = i;
      paint();
      if (wanted === i) { open(i); wanted = -1; }
      if (shown < reached) await wait(rate > 1 ? 60 : 240);
    }
    busy = false;
    if (shown === last) {
      seen.disconnect();
      cat.classList.add('is-calling'); // Ship needs you: the antenna dot pings
      if (target >= 0) follow(target); // a block was opened during the reveal
    }
  }

  // After the reveal: hop to the block that was opened, then settle out of the landing squash.
  async function follow(i) {
    target = i;
    if (!motion) { perches[i].append(cat); perch = i; return; }
    if (busy || shown < last) return;
    busy = true;
    while (perch !== target) {
      await hop(perch, target, 1.4);
      const land = body.animate([{ transform: 'scale(1.24, .72)' }, { transform: 'scale(1, 1)' }], { duration: 320, easing: 'cubic-bezier(.3,1.5,.5,1)' });
      body.getAnimations().forEach((a) => a !== land && a.cancel());
      await done(land);
    }
    busy = false;
  }

  // Crouch, fly a parabola to the next block, land with a squash. Resolves on touchdown.
  async function hop(from, to, rate) {
    const box = root.getBoundingClientRect();
    const a = at(perches[from], box), b = at(perches[to], box);
    const h = bump(a, b);
    const A = 220 / rate, F = (620 + Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.22) / rate, T = A + F;
    const face = b[0] < a[0] ? -1 : 1;

    root.append(cat); // fly in the journey's own coordinates; same spot on screen, so nothing jumps
    const xy = (p) => `translate(${p[0]}px, ${p[1]}px)`;
    cat.style.transform = xy(a);

    if (face !== facing) {
      dir.style.transform = `scaleX(${face})`;
      dir.animate([{ transform: `scaleX(${facing})` }, { transform: `scaleX(${face})` }], { duration: A, easing: 'cubic-bezier(.3,0,.2,1)' });
      facing = face;
    }
    body.animate([
      { offset: 0, transform: 'none' },
      { offset: (A * 0.9) / T, transform: 'scale(1.16, .76)', easing: 'cubic-bezier(.2,0,.2,1)' },
      { offset: (A + 70) / T, transform: 'scale(.88, 1.16) rotate(-16deg)' },
      { offset: (A + F * 0.5) / T, transform: 'scale(1, 1) rotate(0deg)' },
      { offset: (A + F * 0.92) / T, transform: 'scale(.94, 1.08) rotate(18deg)' },
      { offset: 1, transform: 'scale(1.24, .72) rotate(0deg)' },
    ], { duration: T, fill: 'forwards' });
    arc.animate([
      { transform: 'translateY(0)', easing: OUT },
      { transform: `translateY(${-h}px)`, easing: IN },
      { transform: 'translateY(0)' },
    ], { duration: F, delay: A });
    const fly = cat.animate([{ transform: xy(a) }, { transform: xy(b) }], { duration: F, delay: A, fill: 'forwards' });
    await done(fly);

    perches[to].append(cat); // touchdown: ride the block from here on
    perch = to;
    cat.style.transform = '';
    fly.cancel();
  }

  // The block takes the weight, tosses itself up, spins 180° and lands on its role. The caterpillar rides it.
  async function flip(i, rate) {
    const s = stages[i];
    const D = 1050 / rate;
    const lift = blocks[i].offsetWidth * 0.11;
    const dip = lift * 0.22;
    const up = 'cubic-bezier(.2,.6,.35,1)', down = 'cubic-bezier(.55,0,.75,.55)', settle = 'cubic-bezier(.2,.7,.3,1)';
    s.classList.add('is-revealed'); // final state lives in CSS; the animations below only play the way there

    const cube = s.querySelector('.jr-cube').animate([
      { offset: 0, transform: 'translateY(0) rotateY(0deg)', easing: 'cubic-bezier(.3,0,.3,1)' },
      { offset: 0.16, transform: `translateY(${dip}px) rotateY(-6deg)`, easing: up },
      { offset: 0.55, transform: `translateY(${-lift}px) rotateY(112deg)`, easing: down },
      { offset: 0.86, transform: 'translateY(0) rotateY(187deg)', easing: settle },
      { offset: 1, transform: 'translateY(0) rotateY(180deg)' },
    ], { duration: D });
    const ride = { duration: D };
    arc.animate([
      { offset: 0, transform: 'translateY(0)', easing: 'cubic-bezier(.3,0,.3,1)' },
      { offset: 0.16, transform: `translateY(${dip}px)`, easing: up },
      { offset: 0.55, transform: `translateY(${-lift * 2.1}px)`, easing: down },
      { offset: 0.86, transform: 'translateY(0)', easing: settle },
      { offset: 1, transform: 'translateY(0)' },
    ], ride);
    body.animate([ // no offset-0 frame: starts from the landing squash the hop left behind
      { offset: 0.16, transform: 'scale(1.14, .8) rotate(0deg)' },
      { offset: 0.3, transform: 'scale(.92, 1.12) rotate(-6deg)' },
      { offset: 0.55, transform: 'scale(1, 1) rotate(0deg)' },
      { offset: 0.88, transform: 'scale(1.16, .8) rotate(0deg)' },
      { offset: 1, transform: 'scale(1, 1) rotate(0deg)' },
    ], { ...ride, fill: 'forwards' });

    // Light: the front darkens as it turns away, the role face brightens as it comes round, then a glint.
    s.querySelector('.f-front .sh').animate([{ opacity: 0 }, { opacity: 0.55 }], { duration: D * 0.5, easing: 'ease-in' });
    s.querySelector('.f-back .sh').animate([{ opacity: 0.55 }, { opacity: 0.55, offset: 0.45 }, { opacity: 0, offset: 0.9 }], ride);
    s.querySelector('.glint').animate(
      [{ opacity: 0, transform: 'translateX(-100%)' }, { opacity: 1, offset: 0.4 }, { opacity: 0, transform: 'translateX(100%)' }],
      { duration: 700 / rate, delay: D * 0.72, easing: 'ease-out' },
    );
    s.querySelector('.jr-pool').animate([
      { transform: 'scale(1)', opacity: 1 },
      { transform: 'scale(.8)', opacity: 0.55, offset: 0.55 },
      { transform: 'scale(1.06)', opacity: 1, offset: 0.86 },
      { transform: 'scale(1)', opacity: 1 },
    ], ride);

    // The role name rises letter by letter once the face is round; the corners follow.
    $$('.f-name i', s).forEach((c, k) => c.animate(
      [{ transform: 'translateY(110%)' }, { transform: 'translateY(0)' }],
      { duration: 560 / rate, delay: D * 0.5 + (k * 38) / rate, easing: 'cubic-bezier(.3,1.35,.5,1)', fill: 'backwards' },
    ));
    $$('.f-row, .f-plus', s).forEach((el) => el.animate(
      [{ opacity: 0, offset: 0 }], // to-frame left out: ends on the CSS opacity
      { duration: 400 / rate, delay: D * 0.62, easing: 'ease-out', fill: 'backwards' },
    ));

    await done(cube);
    body.getAnimations().forEach((a) => a.cancel()); // back to the CSS pose, which equals the last frame
  }
}
