# Maurf

AI-native code editor and terminal workspace built with Tauri 2, Rust, and React 19.

## Prerequisites

- [Node.js](https://nodejs.org/) (v22+) and [pnpm](https://pnpm.io/)
- [Rust](https://rustup.rs/) (stable)
- [Tauri v2 system prerequisites](https://tauri.app/start/prerequisites/) for your OS

## Getting Started

Install dependencies:

```bash
pnpm install
```

Run in development mode:

```bash
pnpm tauri dev
```

Or run only the Vite frontend server:

```bash
pnpm dev
```

Build a production bundle:

```bash
pnpm tauri build
```

## Checks

```bash
pnpm lint
pnpm check-types
pnpm test
cd src-tauri && cargo test --locked
```
