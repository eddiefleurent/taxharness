import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hangLimitMs, judge, type Oracle } from "../../formal/mutation/oracles.ts";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const ENGINE =
  'const text = require("node:fs").readFileSync("engine.txt", "utf8"); while (text === "loops") {} process.stdout.write(text);';
const DELAY_ENGINE = [
  'const mode = require("node:fs").readFileSync("delay.txt", "utf8").trim();',
  'if (mode === "loop") { for (;;) {} }',
  "const delayMs = Number(mode);",
  'if (delayMs <= 0) { process.stdout.write("right"); } else { setTimeout(() => process.stdout.write("right"), delayMs); }',
].join(" ");
const ORACLE_NAMES = ["z3-replay", "gap-sweep", "federal-worksheets"] as const;
const ORACLE: Oracle = {
  name: "toy",
  args: ["-e", ENGINE],
  input: "",
  verdict: (result) => (result.stdout === "right" ? null : `mismatch ${result.stdout}`),
};

function delayOracle(name: string): Oracle {
  return {
    name,
    args: ["-e", DELAY_ENGINE],
    input: "",
    verdict: (result) => (result.stdout === "right" ? null : `mismatch ${result.stdout}`),
  };
}

function writeDelayDir(root: string, name: string, mode: string): string {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "delay.txt"), mode);
  return dir;
}

describe("how long a stuck mutant may run", () => {
  it("gives a step at least 20 times the healthy run, between 20 s and 120 s", () => {
    runProperty({
      name: "hang limit",
      runs: 80,
      baseSeed: 0x4a26_11c7,
      generate: (rng) => ({ healthy: rng.int(0, 200_000), extra: rng.int(0, 50_000) }),
      check: ({ healthy, extra }) => {
        const limit = hangLimitMs(healthy);
        expect(limit).toBeGreaterThanOrEqual(Math.min(120_000, healthy * 20));
        expect(limit).toBeGreaterThanOrEqual(20_000);
        expect(limit).toBeLessThanOrEqual(120_000);
        expect(hangLimitMs(healthy + extra)).toBeGreaterThanOrEqual(limit);
      },
    });
  });

  it("measures the healthy run once per step and stops only the engine that never ends", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "th-hang-limit-"));
    const engine = (text: string) => {
      const dir = path.join(root, text);
      mkdirSync(dir);
      writeFileSync(path.join(dir, "engine.txt"), text);
      return dir;
    };
    try {
      const control = engine("right");
      const healthy: number[] = [];
      const limitFor = (ms: number) => {
        healthy.push(ms);
        return 1_000;
      };
      expect(await judge(engine("loops"), [ORACLE], control, limitFor)).toEqual({
        killer: "toy",
        detail: "toy timed out after passing pristine control",
      });
      expect((await judge(engine("wrong"), [ORACLE], control, limitFor)).detail).toBe("mismatch wrong");
      expect((await judge(control, [ORACLE], control, limitFor)).killer).toBeNull();
      expect(healthy).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("aborts fail-closed under symmetric contention when oracle.timeoutMs is omitted", async () => {
    await runAsyncProperty({
      name: "symmetric contention exceeding limitMs aborts via pristine control timeout",
      runs: 6,
      baseSeed: 0x5c07_2027,
      generate: (rng) => {
        const limitMs = rng.int(70, 120);
        return { sameDir: rng.bool(0.5), oracleName: rng.pick(ORACLE_NAMES), limitMs, delayMs: limitMs + rng.int(180, 300) };
      },
      check: async (input) => {
        const root = mkdtempSync(path.join(tmpdir(), "th-symmetric-contention-"));
        try {
          const controlDir = writeDelayDir(root, "control", String(input.delayMs));
          const mutantDir = input.sameDir ? controlDir : writeDelayDir(root, "mutant", String(input.delayMs));
          const oracle = delayOracle(input.oracleName);
          expect(oracle.timeoutMs).toBeUndefined();
          await expect(judge(mutantDir, [oracle], controlDir, () => input.limitMs)).rejects.toThrow(
            new RegExp(`${input.oracleName} timed out without a passing pristine control.*control timed out true`),
          );
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    });
  }, 30_000);

  it("confirms hang kills when oracle.timeoutMs is omitted and pristine control finishes within limitMs", async () => {
    await runAsyncProperty({
      name: "true hang mutant is killed when pristine control completes within limitMs",
      runs: 4,
      baseSeed: 0x5c07_3028,
      generate: (rng) => ({ oracleName: rng.pick(ORACLE_NAMES), limitMs: rng.int(600, 900), controlDelayMs: rng.int(0, 20) }),
      check: async (input) => {
        const root = mkdtempSync(path.join(tmpdir(), "th-confirmed-hang-"));
        try {
          const controlDir = writeDelayDir(root, "control", String(input.controlDelayMs));
          const mutantDir = writeDelayDir(root, "mutant", "loop");
          const oracle = delayOracle(input.oracleName);
          expect(oracle.timeoutMs).toBeUndefined();
          expect(await judge(mutantDir, [oracle], controlDir, () => input.limitMs)).toEqual({
            killer: input.oracleName,
            detail: `${input.oracleName} timed out after passing pristine control`,
          });
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    });
  }, 30_000);
});
