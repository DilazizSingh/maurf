// Hero: video, intro sequence, logo idle crawl, pointer follow. Everything below the fold loads from below.js.
import { gsap } from 'gsap';

const root = document.documentElement;
const motion = root.classList.contains('motion');
const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const hero = $('.hero');
const logo = $('.hero-logo svg');
const segs = $$('.mf-body .mf-seg', logo);
const head = $('.mf-head', logo);
const aim = $('.mf-ant-aim', logo);
const ant = $('.mf-ant', logo);
const dot = $('.mf-dot', logo);
const ping = $('.mf-ping', logo);
const PIVOT = '856 151'; // base of the "f" antenna, where it meets the head (wordmark units)

// Nav turns into a glass bar once the page moves.
const nav = $('.nav');
// Over the hero it stays dark in either theme; once scrolled it follows the page theme.
const onScroll = () => {
  const scrolled = scrollY > 24;
  nav.classList.toggle('is-scrolled', scrolled);
  nav.classList.toggle('band-dark', !scrolled);
};
addEventListener('scroll', onScroll, { passive: true });
onScroll();

// Video only where it pays off: wide screens, motion allowed, no data saver. Others keep the poster.
const video = $('.hero-video');
if (motion && matchMedia('(min-width: 768px)').matches && !navigator.connection?.saveData) {
  video.src = video.dataset.src;
  new IntersectionObserver(([e]) => (e.isIntersecting ? video.play().catch(() => {}) : video.pause())).observe(hero);
}

const loadBelow = () => import('./below.js');

if (motion) {
  intro();
} else {
  loadBelow();
}
root.classList.add('js-ok');

function intro() {
  // Phones show the poster straight away (it is the LCP image there); wide screens get the blur-in.
  const wide = matchMedia('(min-width: 768px)').matches;
  const media = wide ? $('[data-intro="media"]') : null;
  const words = $$('.hero-title .wi');
  const ui = $$('[data-intro="ui"]');

  if (media) gsap.set(media, { opacity: 0, scale: 1.08, filter: 'blur(18px)' });
  gsap.set(words, { yPercent: 118 });
  gsap.set(segs, { scale: 0, y: 40, transformOrigin: '50% 100%' });
  gsap.set(aim, { svgOrigin: PIVOT });
  gsap.set(ant, { scaleY: 0, rotation: -24, svgOrigin: PIVOT });
  gsap.set(dot, { scale: 0, transformOrigin: '50% 50%' });
  gsap.set(ui, { opacity: 0, y: 16 });

  // 0–0.4s black, then video, tagline, logo, UI. Interactive by ~2.5s.
  const tl = gsap.timeline({ defaults: { ease: 'power3.out' }, onComplete: () => { idle(); loadBelow(); } });
  if (media) tl.to(media, { opacity: 1, scale: 1, filter: 'blur(0px)', duration: 1.1, ease: 'power2.out', clearProps: 'filter,transform' }, 0.4);
  tl
    .set('.hero-title-art', { opacity: 1 }, 0.75)
    .to(words, { yPercent: 0, duration: 0.7, stagger: 0.13 }, 0.75)
    // The letter scramble is costly main-thread work on phones; they get the plain word reveal.
    .add(() => wide && words.forEach((w, i) => decode(w, i * 0.13)), 0.75)
    .set('.hero-logo', { opacity: 1 }, 1.15)
    .to(segs, { scale: 1, y: 0, duration: 0.55, stagger: 0.08, ease: 'back.out(2.2)' }, 1.15)
    .to(ant, { scaleY: 1, rotation: 0, duration: 0.9, ease: 'elastic.out(1, 0.45)' }, 1.7)
    .to(dot, { scale: 1, duration: 0.3, ease: 'back.out(3)' }, 1.92)
    .to(dot, { scale: 1.3, duration: 0.16, yoyo: true, repeat: 1, ease: 'power2.out' }, 2.2)
    .fromTo(ping, { opacity: 0.9, scale: 1, transformOrigin: '50% 50%' }, { opacity: 0, scale: 2.6, duration: 0.8, ease: 'power2.out' }, 2.2)
    .to(ui, { opacity: 1, y: 0, duration: 0.6, stagger: 0.07, clearProps: 'transform' }, 1.85);
}

// Text decode: each letter flickers through random lime letters, then settles into place, left to right.
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
function decode(wi, delay) {
  const chars = $$('.ch:not(.dotc)', wi);
  const finals = chars.map((c) => c.textContent);
  const box = wi.parentElement;
  box.style.width = `${box.getBoundingClientRect().width}px`; // later words must not shift while letters change width
  chars.forEach((c) => c.classList.add('scr'));
  const pick = (ch) => { const pool = ch === ch.toUpperCase() ? UPPER : LOWER; return pool[(Math.random() * pool.length) | 0]; };
  const state = { p: 0 };
  let last = 0;
  gsap.to(state, {
    p: 1, duration: 0.62, delay, ease: 'none',
    onUpdate() {
      const now = performance.now();
      if (now - last < 42) return;
      last = now;
      const settled = Math.floor(state.p * chars.length);
      chars.forEach((c, k) => {
        if (k < settled) {
          if (c.classList.contains('scr')) { c.textContent = finals[k]; c.classList.remove('scr'); }
        } else c.textContent = pick(finals[k]);
      });
    },
    onComplete() {
      chars.forEach((c, k) => { c.textContent = finals[k]; c.classList.remove('scr'); });
      box.style.width = '';
    },
  });
}

// After the intro: a slow crawl wave through the segments, a lazy antenna sway, and the cursor follow.
function idle() {
  const wave = { y: -9, duration: 1.5, ease: 'sine.inOut', yoyo: true, repeat: -1 };
  segs.forEach((s, i) => gsap.to(s === head ? [s, aim] : s, { ...wave, delay: i * 0.17 }));
  gsap.to(ant, { rotation: 4, duration: 2.4, ease: 'sine.inOut', yoyo: true, repeat: -1 });
  if (finePointer) follow();
}

function follow() {
  const glow = $('.hero-glow');
  const wrap = $('.hero-logo');
  const q = (el, prop, d) => gsap.quickTo(el, prop, { duration: d, ease: 'power3' });
  const gx = q(glow, 'x', 0.9), gy = q(glow, 'y', 0.9);
  const lx = q(wrap, 'x', 1.1), ly = q(wrap, 'y', 1.1);
  const ar = q(aim, 'rotation', 0.8);

  let heroBox, center;
  const measure = () => {
    heroBox = hero.getBoundingClientRect();
    const l = wrap.getBoundingClientRect();
    center = { x: l.left - heroBox.left + l.width * 0.85, y: l.top - heroBox.top + l.height * 0.3 };
  };
  measure();
  gsap.set(glow, { x: center.x, y: center.y });
  glow.classList.add('is-on');
  addEventListener('resize', measure, { passive: true });
  hero.addEventListener('pointerenter', measure);
  hero.addEventListener('pointermove', (e) => {
    const x = e.clientX - heroBox.left, y = e.clientY - heroBox.top;
    gx(x);
    gy(y);
    const dx = (x - center.x) / heroBox.width, dy = (y - center.y) / heroBox.height;
    lx(dx * 18);
    ly(dy * 12);
    ar(gsap.utils.clamp(-16, 16, dx * 48));
  });
  hero.addEventListener('pointerleave', () => { lx(0); ly(0); ar(0); gx(center.x); gy(center.y); });
}

// Magnetic primary buttons (hero and close band).
if (finePointer && motion) {
  $$('.btn-magnet').forEach((b) => {
    const label = b.querySelector('.btn-label');
    const q = (el, prop) => gsap.quickTo(el, prop, { duration: 0.5, ease: 'power3' });
    const bx = q(b, 'x'), by = q(b, 'y'), tx = q(label, 'x'), ty = q(label, 'y');
    b.addEventListener('pointermove', (e) => {
      const r = b.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      bx(dx * 0.22); by(dy * 0.32); tx(dx * 0.1); ty(dy * 0.14);
    });
    b.addEventListener('pointerleave', () => { bx(0); by(0); tx(0); ty(0); });
  });
}
