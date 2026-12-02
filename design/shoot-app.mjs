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
// Serve real repo files to the editor: /home/dev/code/maurf/<rel> -> <repo>/<rel>.
const repo = new URL("..", import.meta.url).pathname;
await p.exposeFunction("__readRepoFile", async (path) => {
  const { readFile } = await import("node:fs/promises");
  const rel = path.replace(/^.*\/code\/maurf\//, "");
  return readFile(repo + rel, "utf8").catch(() => "");
});
if (process.env.FAKE_KEY) await p.addInitScript(() => { window.__FAKE_KEY = true; });
await p.addInitScript(() => {
  let cb = 0; const cbs = {};
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: (fn) => { const id = ++cb; cbs[id] = fn; return id; },
    unregisterCallback: (id) => delete cbs[id],
    convertFileSrc: (p) => p,
    invoke: async (cmd, args) => {
      console.log("IPC " + cmd);
      if (cmd === "secrets_get_all" && window.__FAKE_KEY) return (args?.accounts ?? []).map(() => "sk-preview");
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
      if (cmd === "fs_read_file") {
        const content = await window.__readRepoFile(String(args?.path ?? ""));
        return { kind: "text", content, size: content.length, mtime: 0 };
      }
      if (cmd === "plugin:app|version") return "0.9.0";
      return null;
    },
  };
  window.__TAURI_OS_PLUGIN_INTERNALS__ = { platform: "linux", os_type: "linux", family: "unix", version: "", arch: "x86_64", exe_extension: "", eol: "\n" };
});
await p.goto(url, { waitUntil: "networkidle", timeout: 30000 }).catch((e) => errs.push("goto: " + e.message));
await p.waitForTimeout(2500);
// FILL="Label=value;Label2=value": type into inputs found by accessible label.
for (const pair of (process.env.FILL ?? "").split(";").filter(Boolean)) {
  const [label, ...rest] = pair.split("=");
  await p.getByLabel(label, { exact: true }).first().fill(rest.join("=")).catch((e) => errs.push("fill: " + e.message));
}
for (const name of (process.env.CLICK ?? "").split(",").filter(Boolean)) {
  const target = name.startsWith("label:") ? p.getByLabel(name.slice(6), { exact: true }) : p.getByText(name, { exact: true });
  await target.first().click().catch((e) => errs.push("click: " + e.message));
  await p.waitForTimeout(Number(process.env.CLICK_WAIT ?? 1200));
}
await p.screenshot({ path: out });
console.log("ERRORS", JSON.stringify([...new Set(errs)].slice(0, 8), null, 1));
console.log("CALLS", [...calls].join(", ").slice(0, 1500));
await b.close();
