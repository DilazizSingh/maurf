// Below the fold: smooth scroll, reveals, the role journey, the model picker, card tilt.
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import { credits } from './credits.js';
import './journey.js';
import { bench } from './bench.js';

gsap.registerPlugin(ScrollTrigger);

const motion = document.documentElement.classList.contains('motion');
const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

if (motion) {
  const lenis = new Lenis({ autoRaf: false });
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);

  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]:not(.skip)');
    if (!a) return;
    const id = a.getAttribute('href');
    const el = id === '#top' ? $('#main') : $(id);
    if (!el) return;
    e.preventDefault();
    lenis.scrollTo(id === '#top' ? 0 : el, { duration: 1.3, onComplete: () => el.focus({ preventScroll: true }) });
  });

  gsap.utils.toArray('[data-reveal]').forEach((el) => {
    gsap.from(el, { y: 32, opacity: 0, duration: 0.9, ease: 'power3.out', scrollTrigger: { trigger: el, start: 'top 86%', once: true } });
  });
}

picker();
cards();
closeCrawl();
bench();

// Role → tier picker with a live "credits saved" count.
function picker() {
  const form = $('[data-picker]');
  const out = $('[data-saved]', form);
  const live = $('[data-live]', form);
  const bar = $('[data-bar]', form);
  const spentEl = $('[data-spent]', form);
  const counter = { v: Number(out.textContent) };
  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('change', () => {
    const { spent, baseline, saved } = credits(Object.fromEntries(new FormData(form)));
    bar.style.transform = `scaleX(${spent / baseline})`;
    spentEl.textContent = spent;
    live.textContent = `${saved}% credits saved`;
    gsap.to(counter, { v: saved, duration: motion ? 0.5 : 0, ease: 'power2.out', overwrite: true, onUpdate: () => { out.textContent = Math.round(counter.v); } });
  });
}

// Glass cards: lime border glow follows the pointer; a slight 3D tilt when motion is allowed.
function cards() {
  if (!finePointer) return;
  $$('.card').forEach((card) => {
    const q = (p) => gsap.quickTo(card, p, { duration: 0.6, ease: 'power3' });
    const rx = motion && q('rotationX'), ry = motion && q('rotationY');
    if (motion) gsap.set(card, { transformPerspective: 900 });
    card.addEventListener('pointermove', (e) => {
      const r = card.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
      card.style.setProperty('--mx', `${px * 100}%`);
      card.style.setProperty('--my', `${py * 100}%`);
      if (motion) { rx((0.5 - py) * 7); ry((px - 0.5) * 7); }
    });
    if (motion) card.addEventListener('pointerleave', () => { rx(0); ry(0); });
  });
}

function closeCrawl() {
  const row = $('.close-crawl');
  if (!motion) return row.classList.add('is-full');
  ScrollTrigger.create({ trigger: row, start: 'top 82%', once: true, onEnter: () => row.classList.add('is-full') });
}
