import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hangLimitMs, judge, type Oracle } from "../../formal/mutation/oracles.ts";
import { runProperty } from "../helpers/property-harness.js";

const ENGINE =
  'const text = require("node:fs").readFileSync("engine.txt", "utf8"); while (text === "loops") {} process.stdout.write(text);';
const ORACLE: Oracle = {
  name: "toy",
  args: ["-e", ENGINE],
  input: "",
  verdict: (result) => (result.stdout === "right" ? null : `mismatch ${result.stdout}`),
};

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
});
