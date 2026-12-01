#!/usr/bin/env node
// Runs sample/quality-scene-sample.html against the dev server in headless Chrome and reports
// whether graphics quality behaves as one state across scene switches. Exit code 0 = all checks
// passed. Needs Chrome (set CHROME_PATH if it is not found in the usual places).
//
//   npm run sample:quality
//
// What it checks (see the sample page for the full list): for the low preset, a custom mix and the
// full preset, the settings panel (badge + highlighted buttons), the live renderer (pixel ratio,
// shadows, lamp halos, rain, splashes, fps cap) and localStorage all agree, the values survive two
// lobby<->lago rounds, a Lago first built under low quality creates no shadow/halo for its lamp,
// turning full back on re-enables them once, and a reload / storage change is adopted.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLE = "/sample/quality-scene-sample.html";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });

function findChrome() {
  const hit = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!hit) {
    console.error("NEEDS: Google Chrome (set CHROME_PATH to its executable)");
    process.exit(2);
  }
  return hit;
}

// A tiny Chrome DevTools Protocol client over --remote-debugging-pipe (no WebSocket, no ports).
function launchChrome(chrome, profile) {
  const proc = spawn(
    chrome,
    ["--headless=new", "--no-sandbox", "--disable-gpu", "--enable-unsafe-swiftshader", "--remote-debugging-pipe", "--no-first-run", "--user-data-dir=" + profile, "about:blank"],
    { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
  );
  let buf = Buffer.alloc(0);
  let id = 0;
  let sessionId = null;
  const pending = new Map();
  const pageErrors = [];
  const events = [];
  proc.stdio[4].on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    let i;
    while ((i = buf.indexOf(0)) >= 0) {
      let msg;
      try {
        msg = JSON.parse(buf.subarray(0, i).toString());
      } catch {
        buf = buf.subarray(i + 1);
        continue;
      }
      buf = buf.subarray(i + 1);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails;
        pageErrors.push(d.exception?.description || d.text || "exception");
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        events.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
      }
    }
  });
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const mid = ++id;
      pending.set(mid, { res, rej });
      proc.stdio[3].write(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  return {
    proc,
    send,
    pageErrors,
    events,
    async connect(url) {
      await sleep(800);
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
      await send("Page.enable");
      await send("Runtime.enable");
      await send("Page.navigate", { url });
    },
    async evaluate(expression) {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      return r.result?.value;
    },
  };
}

async function main() {
  const chrome = findChrome();
  const port = await freePort();
  const { createServer: createVite } = await import("vite");
  // configFile: false so vite.config.js's proxy (to the wrangler backend on :8787) is not loaded:
  // the sample runs offline, and the game's own WebSocket/fetch attempts stay quiet instead of
  // spamming ECONNREFUSED through a proxy to a server that is not there.
  const server = await createVite({ root: ROOT, configFile: false, server: { port, strictPort: true, host: "127.0.0.1" }, logLevel: "silent" });
  await server.listen();
  const base = `http://127.0.0.1:${port}`;

  const profile = `C:/temp/lofi-sample-${process.pid}`;
  const client = launchChrome(chrome, profile);
  const timeoutMs = 180_000;
  const t0 = Date.now();
  let report = null;
  try {
    await client.connect(base + SAMPLE);
    while (Date.now() - t0 < timeoutMs) {
      await sleep(1000);
      const st = await client.evaluate(
        "({ r: document.body.dataset.result || '', p: (document.querySelector('#report') || {}).textContent || '' })",
      );
      if (st && (st.r === "pass" || st.r === "fail" || st.r === "error")) {
        try {
          report = JSON.parse(st.p);
        } catch {
          report = { pass: false, error: st.p };
        }
        break;
      }
    }
  } finally {
    client.proc.kill();
    await server.close().catch(() => {});
  }

  if (!report) {
    console.error("TIMEOUT: the sample did not report a result within " + timeoutMs / 1000 + "s");
    if (client.pageErrors.length) console.error("page errors:\n" + client.pageErrors.slice(0, 10).join("\n"));
    process.exit(1);
  }

  const checks = report.checks || [];
  const fails = checks.filter((c) => !c.ok);
  for (const f of fails) console.error(`FAIL | ${f.name} | ${f.detail}`);
  if (client.pageErrors.length) console.error("page errors:\n" + client.pageErrors.slice(0, 10).join("\n"));

  const summary = report.pass ? "PASS" : "FAIL";
  console.log(`${summary}: ${checks.length - fails.length}/${checks.length} checks passed${report.error ? " — " + report.error : ""}`);
  process.exit(report.pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e?.stack || String(e));
  process.exit(1);
});
