// Screenshots the real frontend (vite dev server) in headless Chromium with a
// stubbed Tauri IPC, so UI changes can be checked without the Rust backend.
// Usage: npx vite --port 5199 & node design/shoot-app.mjs http://localhost:5199/ out.png [dark|light]
import { chromium } from "playwright";
import { homedir } from "node:os";
const [url, out, scheme] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: `${homedir()}/.cache/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell` });
const p = await b.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, colorScheme: scheme || "dark" });
const errs = [], calls = new Set();
p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); if (m.text().startsWith("IPC ")) calls.add(m.text()); });
await p.addInitScript(() => {
  let cb = 0; const cbs = {};
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: (fn) => { const id = ++cb; cbs[id] = fn; return id; },
    unregisterCallback: (id) => delete cbs[id],
    convertFileSrc: (p) => p,
    invoke: async (cmd, args) => {
      console.log("IPC " + cmd);
      if (cmd === "plugin:event|listen") return 1;
      if (cmd.startsWith("plugin:store|")) return cmd.endsWith("|get") ? [null, false] : cmd.endsWith("|load") ? 1 : /(entries|keys|values)$/.test(cmd) ? [] : null;
      if (cmd === "plugin:os|platform") return "linux";
      if (cmd.startsWith("plugin:os|")) return "";
      if (cmd === "fs_read_dir") {
        const d = (n) => ({ name: n, kind: "dir", size: 0, mtime: 0, gitignored: false }), f = (n) => ({ name: n, kind: "file", size: 1200, mtime: 0, gitignored: false });
        return String(args?.path).endsWith("maurf") ? [d("packages"), d("scripts"), d("src"), d("src-tauri"), f("index.html"), f("package.json"), f("PRODUCT.md"), f("README.md"), f("tsconfig.json"), f("vite.config.ts")]
          : [d("app"), d("components"), d("modules"), d("styles"), f("main.tsx")];
      }
      if (cmd.includes("home") || cmd.endsWith("_dir")) return "/home/dev/code/maurf";
      if (/(entries|keys|get_all|files|list|_ls|read_dir)$/.test(cmd)) return [];
      if (cmd === "pty_stream_open") return new Promise(() => {});
      if (cmd === "pty_shell_name") return "zsh";
      if (cmd === "plugin:app|version") return "0.9.0";
      return null;
    },
  };
  window.__TAURI_OS_PLUGIN_INTERNALS__ = { platform: "linux", os_type: "linux", family: "unix", version: "", arch: "x86_64", exe_extension: "", eol: "\n" };
});
await p.goto(url, { waitUntil: "networkidle", timeout: 30000 }).catch((e) => errs.push("goto: " + e.message));
await p.waitForTimeout(3000);
await p.screenshot({ path: out });
console.log("ERRORS", JSON.stringify([...new Set(errs)].slice(0, 8), null, 1));
console.log("CALLS", [...calls].join(", ").slice(0, 1500));
await b.close();
