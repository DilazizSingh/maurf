---
version: 1
slug: "src"
primary_target: "src"
related_targets: ["src/settings"]
---

# Surface: Maurf main window and Settings window

Mode: Operate. Code-led (app screens). Scope: the whole desktop shell (`src/app`, `src/modules/*`, `src/components`, `src/settings`).

Audience and job: developers supervising external CLI agents and Maurf's own agent at the same time; they need to see who is running, who needs them, and what changed, then accept or reject in place. Constraints: UI layer only, no feature removed, perf budgets enforced by tests, 16 built-in + user themes keep working.

## Direction contract

THESIS: A quiet ink workspace where the only living colour is agent activity. It refuses the category default: a grey VS Code clone with a blue accent and a chat sidebar bolted on.

OWN-WORLD: Ink grounds tinted toward the mark's lime (hue ~128, chroma at most 0.012) in four surface steps; lime #C1FF71 is the single accent (focus, selection, primary action, running); coral #F28583 is reserved as the antenna's signal and means only "needs you". Inter with tabular figures for UI, JetBrains Mono with ligatures only for code and terminal. Hairline borders before shadows, 6 px control radii, 10 px pane radii. Signature move "The Crawl": agent progress drawn as a chain of round segments like the caterpillar's body; done segments filled lime, pending ones a ring, the running head ticks, a waiting head turns coral, a failed one red.

STORY: The developer glances right and sees which agents crawl and which one glows coral, opens it, reads the diff, presses Accept, and is back in the editor without touching the mouse.

FIRST VIEWPORT: 40 px title bar (space switcher left, command center centred, attention bell and layout toggles right); 48 px activity bar; 264 px explorer; editor area with tabs, breadcrumbs and code; 240 px bottom panel with Terminal, Problems, Output; 384 px agent panel with session header, Crawl timeline, diff card (Accept primary, Reject secondary) and composer; 26 px status bar.

FORM: pinned brief, no roll. seed: none (pinned) "Restrained palette with one accent color derived from the Maurf logo. Dark theme by default, plus a light theme, and follow the system theme." and "Layout: activity bar, collapsible/resizable sidebar (explorer, search, source control), editor area with tabs and splits, bottom panel (terminal, problems, output), and a dedicated agent panel."

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved

- Output panel source (LSP and agent logs exist; no generic output channel yet).
- Terminal sessions moving from tabs into the bottom panel need a remount-free path for the WebGPU canvas; confirm with the user before that step.
