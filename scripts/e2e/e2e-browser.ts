import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const AB = "./node_modules/.bin/agent-browser";

const JS_STRING_LITERAL_ESCAPES: Partial<Record<string, string>> = {
  "<": "\\u003C",
  ">": "\\u003E",
  "&": "\\u0026",
  "/": "\\u002F",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

export function jsStringLiteral(value: string): string {
  return JSON.stringify(value).replace(/[<>&/\u2028\u2029]/g, (ch) => JS_STRING_LITERAL_ESCAPES[ch] ?? ch);
}

export class BrowserSession {
  readonly name: string;

  constructor() {
    this.name = `taxharness-e2e-${process.pid}`;
    const socketDir = process.env.AGENT_BROWSER_SOCKET_DIR ?? join(tmpdir(), "agent-browser");
    process.env.AGENT_BROWSER_SOCKET_DIR = socketDir;
    mkdirSync(socketDir, { recursive: true });
  }

  run(args: string[]): string {
    const result = spawnSync(AB, ["--session", this.name, ...args], { encoding: "utf8", env: process.env, timeout: 120_000 });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const detail = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
      throw new Error(`agent-browser ${args.join(" ")} failed: ${detail}`);
    }
    return (result.stdout ?? "").replace(/\s+$/, "");
  }

  open(url: string): void {
    this.run(["--args", "--no-sandbox,--disable-gpu", "open", url]);
    this.run(["wait", "--load", "networkidle"]);
  }

  goto(url: string): void {
    this.run(["open", url]);
    this.run(["wait", "--load", "load"]);
  }

  click(selector: string): void {
    this.run(["scrollintoview", selector]);
    this.run(["click", selector]);
  }

  clickSettled(selector: string): void {
    this.watchScrollIdle();
    this.waitFn("window.__e2eScrollIdle === true");
    this.run(["scrollintoview", selector]);
    this.watchScrollIdle();
    this.waitFn("window.__e2eScrollIdle === true");
    this.run(["click", selector]);
  }

  private watchScrollIdle(): void {
    this.eval(`(() => {
      if (window.__e2eScrollIdleFrame) cancelAnimationFrame(window.__e2eScrollIdleFrame);
      window.__e2eScrollIdle = false;
      let lastX = window.scrollX;
      let lastY = window.scrollY;
      let stable = 0;
      const tick = () => {
        const x = window.scrollX;
        const y = window.scrollY;
        stable = x === lastX && y === lastY ? stable + 1 : 0;
        lastX = x;
        lastY = y;
        if (stable >= 3) {
          window.__e2eScrollIdle = true;
          window.__e2eScrollIdleFrame = undefined;
          return;
        }
        window.__e2eScrollIdleFrame = window.requestAnimationFrame(tick);
      };
      window.__e2eScrollIdleFrame = window.requestAnimationFrame(tick);
    })()`);
  }

  waitFn(expression: string): void {
    for (let attempt = 1; ; attempt += 1) {
      try {
        this.run(["wait", "--fn", expression]);
        return;
      } catch (error) {
        const navigated = error instanceof Error && error.message.includes("Inspected target navigated or closed");
        if (!navigated || attempt >= 5) throw error;
      }
    }
  }

  close(): void {
    spawnSync(AB, ["--session", this.name, "close"], { encoding: "utf8", timeout: 30_000 });
  }

  title(): string {
    return this.run(["get", "title"]);
  }

  bodyText(): string {
    return this.run(["get", "text", "body"]);
  }

  clickButton(name: string): void {
    const resolved = this.resolveButton(name);
    if (!resolved) {
      throw new Error(`FAIL: no unique button matches ${JSON.stringify(name)} exactly`);
    }
    if (resolved.role === "tab") this.eval("window.scrollTo(0, 0)");
    this.run(["find", "role", resolved.role, "click", "--name", resolved.label, "--exact"]);
  }

  private resolveButton(name: string): { label: string; role: "button" | "tab" } | undefined {
    const resolved = this.eval(`(() => {
      const normalize = (value) => value.replace(/\\s+/g, " ").trim();
      const wanted = normalize(${jsStringLiteral(name)});
      const countSuffix = /^\\(\\d+ (?:clue|clues|line|lines|page|pages)\\)$/;
      const allMatches = [...document.querySelectorAll("button")].filter((candidate) => {
        const label = normalize(candidate.getAttribute("aria-label") || candidate.textContent || "");
        if (label === wanted) return true;
        return label.startsWith(wanted + " ") && countSuffix.test(label.slice(wanted.length + 1));
      });
      const visibleMatches = allMatches.filter((candidate) => !candidate.closest("details:not([open])"));
      const matches = visibleMatches.length > 0 ? visibleMatches : allMatches;
      if (matches.length !== 1) return "";
      let parent = matches[0].closest("details");
      while (parent) {
        parent.open = true;
        parent = parent.parentElement?.closest("details") ?? null;
      }
      matches[0].scrollIntoView({ block: "center", behavior: "instant" });
      const label = normalize(matches[0].getAttribute("aria-label") || matches[0].textContent || "");
      const role = matches[0].getAttribute("role") === "tab" ? "tab" : "button";
      return JSON.stringify({ label, role });
    })()`);
    if (resolved.length === 0) return undefined;
    const parsed: unknown = JSON.parse(resolved);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const label = "label" in parsed && typeof parsed.label === "string" ? parsed.label : undefined;
    const role = "role" in parsed && (parsed.role === "tab" || parsed.role === "button") ? parsed.role : undefined;
    if (!label || !role) return undefined;
    return { label, role };
  }

  fill(selector: string, value: string): void {
    this.run(["scrollintoview", selector]);
    const args = value.startsWith("-") ? ["fill", selector, "--", value] : ["fill", selector, value];
    this.run(args);
  }

  select(selector: string, value: string): void {
    this.run(["select", selector, value]);
  }

  waitText(text: string): void {
    this.run(["wait", "--text", text]);
  }

  screenshot(path: string): void {
    this.run(["screenshot", path]);
  }

  eval(script: string): string {
    return unwrapEval(this.run(["eval", script]));
  }

  evalStdin(script: string): string {
    const result = spawnSync(AB, ["--session", this.name, "eval", "--stdin"], {
      encoding: "utf8",
      env: process.env,
      input: script,
      timeout: 120_000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`agent-browser eval --stdin failed: ${`${result.stderr ?? ""}${result.stdout ?? ""}`.trim()}`);
    return unwrapEval((result.stdout ?? "").replace(/\s+$/, ""));
  }

  errors(): string {
    return this.run(["errors"]).trim();
  }

  consoleErrors(): string[] {
    const result = z
      .object({ data: z.object({ messages: z.array(z.object({ type: z.string(), text: z.string() })) }) })
      .parse(JSON.parse(this.run(["--json", "console"])));
    return result.data.messages.filter((message) => message.type === "error").map((message) => message.text);
  }

  upload(selector: string, files: string[]): void {
    this.run(["upload", selector, ...files]);
  }

  download(selector: string, path: string): void {
    this.run(["download", selector, path]);
  }
}

function unwrapEval(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export function requireIncludes(haystack: string, needle: string, label: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(`FAIL: ${label}: missing ${JSON.stringify(needle)}`);
  }
}
