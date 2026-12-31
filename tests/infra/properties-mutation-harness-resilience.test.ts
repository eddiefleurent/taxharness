import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assertSupportedBun, isOlderVersion } from "../../formal/mutation/bun-version.ts";
import { run } from "../../formal/mutation/oracles.ts";
import { checkReplayAssertions, countReplayFailures } from "../../formal/mutation/replay-assertion-guard.ts";
import { runProperty } from "../helpers/property-harness.js";

const WORKER = path.resolve("formal/mutation/mutant-worker.ts");
const directories: string[] = [];
const children: ChildProcess[] = [];

afterAll(() => {
  for (const child of children) child.kill("SIGKILL");
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  directories.push(directory);
  return directory;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return !(existsSync(`/proc/${pid}/stat`) && /\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")));
}

type Reply = Record<string, unknown>;

function workerFor(directory: string) {
  const child = spawn("bun", [WORKER, directory, path.join(directory, "replay.json"), path.join(directory, "gap.json")], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    serialization: "json",
  });
  children.push(child);
  const replyTo = (accepts: (reply: Reply) => boolean): Promise<Reply> =>
    new Promise((resolve) => {
      const listen = (reply: unknown) => {
        if (!accepts(reply as Reply)) return;
        child.off("message", listen);
        resolve(reply as Reply);
      };
      child.on("message", listen);
    });
  return { child, replyTo };
}

describe("mutation harness resilience", () => {
  it("ends a timed-out step even when its own workers still hold the output pipe", async () => {
    const pidFile = path.join(tempDir("th-run-timeout-"), "pid");
    const grandchild = "setInterval(() => {}, 1000)";
    const parent = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "inherit" }); require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);`;
    const result = await run(process.execPath, ["-e", parent], tmpdir(), "", process.env, 1_500);
    expect(result.timedOut).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8"));
    await expect.poll(() => isAlive(pid), { timeout: 5_000 }).toBe(false);
  }, 20_000);

  it("stops the running step's processes when the run itself is interrupted", async () => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const directory = tempDir("th-run-signal-");
      const pidFile = path.join(directory, "pid");
      const step = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
      const driver = path.join(directory, "driver.ts");
      writeFileSync(
        driver,
        `import { run } from ${JSON.stringify(path.resolve("formal/mutation/oracles.ts"))};\nawait run(process.execPath, ["-e", ${JSON.stringify(step)}], ${JSON.stringify(directory)});\n`,
      );
      const child = spawn("bun", [driver], { stdio: "ignore" });
      children.push(child);
      const exited = new Promise<NodeJS.Signals | null>((resolve) => child.once("exit", (_, by) => resolve(by)));
      await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0, { timeout: 10_000 }).toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8"));
      expect(isAlive(pid)).toBe(true);
      child.kill(signal);
      expect(await exited).toBe(signal);
      await expect.poll(() => isAlive(pid), { timeout: 5_000 }).toBe(false);
    }
  }, 40_000);

  it("stops a step that was only just started when the interrupt arrives", async () => {
    for (const signal of ["INT", "TERM", "INT", "TERM"]) {
      const directory = tempDir("th-run-early-signal-");
      const pidFile = path.join(directory, "pid");
      const step = `echo $$ > "${pidFile}"; kill -${signal} $PPID; exec sleep 60`;
      const driver = path.join(directory, "driver.ts");
      writeFileSync(
        driver,
        `import { run } from ${JSON.stringify(path.resolve("formal/mutation/oracles.ts"))};\nawait run("/bin/sh", ["-c", ${JSON.stringify(step)}], ${JSON.stringify(directory)});\n`,
      );
      expect(spawnSync("bun", [driver], { stdio: "ignore", timeout: 20_000 }).signal).toBe(`SIG${signal}`);
      const pid = Number(readFileSync(pidFile, "utf8"));
      await expect.poll(() => isAlive(pid), { timeout: 5_000 }).toBe(false);
    }
  }, 40_000);

  it("judges the mutant after an import crash in a fresh worker", () => {
    const directory = tempDir("th-worker-restart-");
    mkdirSync(path.join(directory, "formal/z3"), { recursive: true });
    writeFileSync(path.join(directory, "replay.json"), JSON.stringify({ payload: { rows: [1] }, certified: { rows: [1] } }));
    writeFileSync(path.join(directory, "gap.json"), "[]");
    writeFileSync(path.join(directory, "formal/z3/bun_sync_runner_ast_checks.js"), "export function runAstMutationChecks() {}\n");
    const healthy = "export function runReplayInput() { return { rows: [globalThis.poisoned ? 2 : 1] }; }\n";
    const crash = `globalThis.poisoned = true;\nthrow new TypeError("broken at import");\n${healthy}`;
    const driver = path.join(directory, "driver.ts");
    writeFileSync(
      driver,
      `import { writeFileSync } from "node:fs";
import { PersistentWorker } from ${JSON.stringify(path.resolve("formal/mutation/worker-pool.ts"))};
const runner = ${JSON.stringify(path.join(directory, "formal/z3/bun_sync_runner.js"))};
const worker = new PersistentWorker(${JSON.stringify(directory)}, "replay.json", "gap.json");
const killers = [];
for (const [index, source] of ${JSON.stringify([healthy, crash, healthy])}.entries()) {
  writeFileSync(runner, source);
  const judged = await worker.evalMutant({ type: "eval", id: String(index), slice: ["rows"], runGap: false, sidecars: [], fastRemaining: [], slowRemaining: [], reloadPaths: [runner] });
  killers.push(judged.status === "ok" ? judged.result.killer : judged);
}
worker.kill();
console.log(JSON.stringify(killers));
`,
    );
    const outcome = spawnSync("bun", [driver], { cwd: directory, encoding: "utf8" });
    expect(outcome.status, outcome.stderr).toBe(0);
    expect(JSON.parse(outcome.stdout)).toEqual([null, "z3-replay", null]);
  }, 30_000);

  it("leaves no empty form folder after a failed download and keeps one that holds forms", () => {
    const root = tempDir("th-fetch-forms-");
    cpSync("scripts/dev", path.join(root, "scripts/dev"), { recursive: true });
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "curl"), "#!/bin/sh\nexit 22\n", { mode: 0o755 });
    writeFileSync(path.join(bin, "bun"), '#!/bin/sh\ncase "$*" in *--irs-list*) echo "tax_year f1040.pdf";; esac\n', { mode: 0o755 });
    runProperty({
      name: "failed form download",
      runs: 8,
      baseSeed: 0xf0_2025,
      generate: (rng) => ({
        year: String(rng.int(2030, 2090)),
        kept: rng.pick([[], ["f1099.pdf"], ["states/ca_540.pdf"]]),
        states: rng.bool(),
      }),
      check: ({ year, kept, states }) => {
        const folder = path.join(root, "assets/forms", year);
        rmSync(folder, { recursive: true, force: true });
        if (states) mkdirSync(path.join(folder, "states"), { recursive: true });
        for (const name of kept) {
          mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
          writeFileSync(path.join(folder, name), "%PDF-");
        }
        const fetch = spawnSync("bash", [path.join(root, "scripts/dev/fetch-forms.sh"), "--year", year], {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        });
        expect(fetch.status).toBe(1);
        expect(fetch.stderr).toContain("could not download");
        expect(existsSync(folder)).toBe(kept.length > 0);
        for (const name of kept) expect(existsSync(path.join(folder, name))).toBe(true);
      },
    });
  }, 30_000);

  it("reports whether a mutant crashed while importing or only while replaying a row", async () => {
    const directory = tempDir("th-worker-");
    mkdirSync(path.join(directory, "formal/z3"), { recursive: true });
    const runner = path.join(directory, "formal/z3/bun_sync_runner.js");
    const replayBody = "export function runReplayInput(input) { return { rows: input.rows.map((row) => row) }; }\n";
    writeFileSync(path.join(directory, "replay.json"), JSON.stringify({ payload: { rows: [1] }, certified: { rows: [1] } }));
    writeFileSync(path.join(directory, "gap.json"), "[]");
    writeFileSync(path.join(directory, "formal/z3/bun_sync_runner_ast_checks.js"), "export function runAstMutationChecks() {}\n");
    writeFileSync(runner, replayBody);
    const { child, replyTo } = workerFor(directory);
    await replyTo((reply) => reply.type === "ready");
    const judge = async (id: string, source: string) => {
      writeFileSync(runner, source);
      const reply = replyTo((message) => message.type === "result" && message.id === id);
      child.send({
        type: "eval",
        id,
        slice: ["rows"],
        runGap: false,
        sidecars: [],
        fastRemaining: [],
        slowRemaining: [],
        reloadPaths: [runner],
      });
      return await reply;
    };
    expect(await judge("clean", replayBody)).toMatchObject({ killer: null });
    const atImport = await judge("import", `throw new TypeError("broken at import");\n${replayBody}`);
    expect(atImport).toMatchObject({ killer: "z3-replay", importCrashed: true });
    const inRow = await judge("row", 'export function runReplayInput() { throw new TypeError("broken in a row"); }\n');
    expect(inRow).toMatchObject({ killer: "z3-replay" });
    expect(inRow.importCrashed).toBeUndefined();
  }, 30_000);

  it("refuses a Bun older than the pinned one and accepts the pinned one or newer", () => {
    runProperty({
      name: "version order is numeric, part by part",
      runs: 200,
      baseSeed: 0xb0_1500,
      generate: (rng) => ({
        actual: [rng.int(0, 2), rng.int(0, 12), rng.int(0, 12)],
        pinned: [rng.int(0, 2), rng.int(0, 12), rng.int(0, 12)],
      }),
      check: ({ actual, pinned }) => {
        const rank = ([major = 0, minor = 0, patch = 0]: number[]) => major * 10_000 + minor * 100 + patch;
        expect(isOlderVersion(actual.join("."), pinned.join("."))).toBe(rank(actual) < rank(pinned));
      },
    });
    const directory = tempDir("th-bun-pin-");
    writeFileSync(path.join(directory, ".bun-version"), "1.5.0\n");
    expect(() => assertSupportedBun("1.4.5", directory)).toThrow("need Bun 1.5.0 or later");
    expect(() => assertSupportedBun(undefined, directory)).toThrow("not Bun");
    expect(() => assertSupportedBun("1.5.0", directory)).not.toThrow();
    expect(() => assertSupportedBun("1.10.0-canary.1", directory)).not.toThrow();
  });
});

describe("hard-coded replay check guard", () => {
  it("counts every way a replay can fail but not text or comments that mention one", () => {
    runProperty({
      name: "replay failure count",
      runs: 40,
      baseSeed: 0x5e1f_c4ec,
      generate: (rng) => ({ throws: rng.int(0, 5), exits: rng.int(0, 5), importsAssert: rng.bool() }),
      check: ({ throws, exits, importsAssert }) => {
        const lines = [
          ...(importsAssert ? ['import assert from "node:assert/strict";'] : []),
          ...Array.from({ length: throws }, (_, index) => `if (value === ${index}) { throw new RangeError("expected ${index}"); }`),
          ...Array.from({ length: exits }, () => "process.exit(1);"),
          'const text = "throw new Error";',
          "/* throw new Error */",
        ];
        expect(countReplayFailures("probe.js", lines.join("\n"))).toBe(throws + exits + (importsAssert ? 1 : 0));
      },
    });
  });

  it("follows imports and names the runner that gains a hard-coded check", () => {
    const root = tempDir("th-replay-guard-");
    const entry = "formal/z3/entry.js";
    const helper = "formal/z3/helper.js";
    mkdirSync(path.join(root, "formal/z3"), { recursive: true });
    writeFileSync(path.join(root, entry), 'import { run } from "./helper.js";\nexport const rows = run({});\n');
    writeFileSync(path.join(root, helper), 'export function run(c) { if (c.x !== 5) throw new RangeError("x"); }\n');
    expect(checkReplayAssertions(root, {}, [entry])).toEqual([expect.stringContaining(`${helper} can fail in 1 places and 0 are allowed`)]);
    expect(checkReplayAssertions(root, {}, [entry])[0]).toMatch(
      /do not put parity throws.*emit the engine's direct values.*let Z3 verify/i,
    );
    expect(checkReplayAssertions(root, { [helper]: { failures: 1 } }, [entry])).toEqual([]);
    expect(checkReplayAssertions(root, { [helper]: { failures: 2 } }, [entry])).toEqual([expect.stringContaining("lower its")]);
    expect(checkReplayAssertions(root, { [helper]: { failures: 1 }, "formal/z3/gone.js": { failures: 1 } }, [entry])).toEqual([
      expect.stringContaining("no longer runs it"),
    ]);
  });

  it("finds no hard-coded check in this repository's replay", () => {
    expect(checkReplayAssertions(process.cwd())).toEqual([]);
  });
});
