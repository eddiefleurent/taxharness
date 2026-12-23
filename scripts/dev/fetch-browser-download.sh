#!/usr/bin/env bash

find_chrome_bin() {
  local candidate
  for bin in \
    google-chrome \
    google-chrome-stable \
    chromium \
    chromium-browser \
    brave-browser \
    brave \
    /usr/bin/google-chrome \
    /usr/bin/google-chrome-stable \
    /usr/bin/chromium \
    /opt/google/chrome/chrome \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" \
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"; do
    if command -v "${bin}" >/dev/null 2>&1; then
      command -v "${bin}"
      return 0
    fi
    if [ -x "${bin}" ]; then
      echo "${bin}"
      return 0
    fi
  done
  for candidate in "${HOME}/.agent-browser/browsers/"*/chrome "${HOME}/.cache/ms-playwright/"*/chrome-linux*/chrome; do
    if [ -x "${candidate}" ]; then
      echo "${candidate}"
      return 0
    fi
  done
  return 1
}

try_browser_download() {
  local url="$1"
  local dest="$2"
  if [ "${TAXHARNESS_ALLOW_BROWSER_DOWNLOAD:-0}" != "1" ]; then
    echo "Notice: browser download fallback is disabled; set TAXHARNESS_ALLOW_BROWSER_DOWNLOAD=1 to use an installed Chrome/Chromium, or use the release mirror (GH_TOKEN / TAXHARNESS_FORMS_MIRROR_URL) or manual download." >&2
    return 1
  fi
  local chrome_bin
  chrome_bin="$(find_chrome_bin)" || {
    echo "Notice: no installed Chrome/Chromium found; use the release mirror (GH_TOKEN / TAXHARNESS_FORMS_MIRROR_URL) or download the PDF manually." >&2
    return 1
  }
  "${BUN_BIN}" -e '
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [chromeBin, url, dest] = process.argv.slice(1);
const profile = mkdtempSync(join(tmpdir(), "taxharness-chrome-"));
const port = 19222 + Math.floor(Math.random() * 10000);
const origin = new URL(url).origin;
const proc = spawn(chromeBin, [
  "--headless=new", "--disable-gpu",
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  origin,
], { stdio: "ignore" });
let ws;
let deadline;
proc.on("error", () => {});
const bounded = (promise) => Promise.race([promise, new Promise((_, reject) => {
  deadline = setTimeout(() => reject(new Error("Browser download timed out")), 15000);
})]).finally(() => clearTimeout(deadline));
try {
  let wsUrl = "";
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(500) })).json();
      const page = targets.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch {}
  }
  if (!wsUrl) throw new Error("Browser debugging target did not appear");
  await new Promise((r) => setTimeout(r, 1500));
  ws = new WebSocket(wsUrl);
  await bounded(new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }));
  let id = 1;
  const send = (method, params = {}) => new Promise((resolve) => {
    const reqId = id++;
    const handler = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === reqId) { ws.removeEventListener("message", handler); resolve(msg); }
    };
    ws.addEventListener("message", handler);
    ws.send(JSON.stringify({ id: reqId, method, params }));
  });
  const res = await bounded(send("Runtime.evaluate", {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const r = await fetch(${JSON.stringify(url)});
      if (!r.ok) return { ok: false, status: r.status };
      const buf = new Uint8Array(await r.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
      return { ok: true, b64: btoa(bin) };
    })()`,
  }));
  const val = res?.result?.result?.value;
  if (!val?.ok || !val.b64) throw new Error("Browser did not return the PDF");
  writeFileSync(dest, Buffer.from(val.b64, "base64"));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  proc.kill();
  ws?.close();
  rmSync(profile, { recursive: true, force: true });
}
' "${chrome_bin}" "${url}" "${dest}"
}
