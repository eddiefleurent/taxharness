import { describe, expect, it } from "vitest";
import { CarryforwardImportError, parsePriorYearCarryforward } from "../../src/parsers/carryforward.js";
import { parseBoundedJson } from "../../src/security/json-guard.js";
import { jsonPost, VALID_INPUT } from "../helpers/hardening-harness.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const MAX_MS = 1500;
const COMPUTE_PATHS = ["/api/calculate", "/api/export/sheet", "/api/export/txf"] as const;

function nestedArrays(depth: number): string {
  return "[".repeat(depth) + "]".repeat(depth);
}

function nestedObjects(depth: number): string {
  return `${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`;
}

function wideArray(length: number): string {
  return `[${Array.from({ length }, () => "0").join(",")}]`;
}

function wideObject(keys: number): string {
  return `{${Array.from({ length: keys }, (_, i) => `"k${i}":0`).join(",")}}`;
}

async function timed<T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  const value = await run();
  return { value, ms: performance.now() - start };
}

describe("JSON complexity guards: HTTP API bodies", () => {
  it("Property 150: deep, wide and long-string bodies fail closed with 400 and never reach schema validation", async () => {
    await runAsyncProperty({
      name: "http json complexity",
      runs: 12,
      baseSeed: 0x1500_0001,
      generate: (rng) => ({
        path: rng.pick(COMPUTE_PATHS),
        body: rng.pick([
          nestedArrays(rng.int(2000, 20_000)),
          nestedObjects(rng.int(2000, 20_000)),
          wideArray(rng.int(25_000, 60_000)),
          wideObject(rng.int(25_000, 60_000)),
          `{"note":"${"x".repeat(rng.int(70_000, 200_000))}"}`,
        ]),
      }),
      check: async ({ path, body }) => {
        const { value, ms } = await timed(() => jsonPost(path, body, {}));
        expect(value.status).toBe(400);
        expect(await value.json()).toEqual({ error: "json_too_complex" });
        expect(ms).toBeLessThan(MAX_MS);
      },
    });
  });

  it("Property 151: unbalanced brackets and strings with escaped quotes never overflow or hang", async () => {
    await runAsyncProperty({
      name: "http json hostile text",
      runs: 10,
      baseSeed: 0x1500_0002,
      generate: (rng) => ({
        path: rng.pick(COMPUTE_PATHS),
        body: rng.pick([
          "[".repeat(rng.int(5000, 50_000)),
          `"${'\\"'.repeat(rng.int(1000, 30_000))}`,
          `${"{".repeat(rng.int(5000, 50_000))}"`,
        ]),
      }),
      check: async ({ path, body }) => {
        const { value, ms } = await timed(() => jsonPost(path, body, {}));
        expect([400, 413]).toContain(value.status);
        expect(JSON.stringify(await value.json())).not.toMatch(/stack|RangeError|at /);
        expect(ms).toBeLessThan(MAX_MS);
      },
    });
  });

  it("Property 152: a valid large return just under the limits still parses and calculates", async () => {
    await runAsyncProperty({
      name: "http valid large return",
      runs: 6,
      baseSeed: 0x1500_0003,
      generate: (rng) => rng.int(50, 400),
      check: async (count) => {
        const w2s = Array.from({ length: count }, (_, i) => ({ ...VALID_INPUT.w2s?.[0], id: `w${i}`, employer: `Employer ${i}` }));
        const body = JSON.stringify({ ...VALID_INPUT, w2s });
        const { value, ms } = await timed(() => jsonPost("/api/calculate", body, {}));
        expect(await value.json()).not.toEqual({ error: "json_too_complex" });
        expect(value.status).not.toBe(500);
        expect(ms).toBeLessThan(MAX_MS * 4);
      },
    });
  });
});

describe("JSON complexity guards: shared bounded parser and carryforward import", () => {
  it("Property 153: parseBoundedJson accepts exactly the shapes under the documented limits", () => {
    expect(parseBoundedJson(nestedArrays(64)).ok).toBe(true);
    expect(parseBoundedJson(nestedArrays(65))).toEqual({ ok: false, reason: "json_too_complex" });
    expect(parseBoundedJson(wideArray(20_000)).ok).toBe(true);
    expect(parseBoundedJson(wideArray(20_001))).toEqual({ ok: false, reason: "json_too_complex" });
    expect(parseBoundedJson(wideObject(20_000)).ok).toBe(true);
    expect(parseBoundedJson(wideObject(20_001))).toEqual({ ok: false, reason: "json_too_complex" });
    expect(parseBoundedJson(`"${"y".repeat(65_536)}"`).ok).toBe(true);
    expect(parseBoundedJson(`"${"y".repeat(65_537)}"`)).toEqual({ ok: false, reason: "json_too_complex" });
    expect(parseBoundedJson(" ".repeat(1024 * 1024 + 1))).toEqual({ ok: false, reason: "payload_too_large" });
    expect(parseBoundedJson("{not json")).toEqual({ ok: false, reason: "invalid_json" });
    expect(parseBoundedJson('{"s":"a\\"[[[[,,,,"}')).toEqual({ ok: true, value: { s: 'a"[[[[,,,,' } });
  });

  it("Property 154: carryforward JSON text and objects over the limits throw CarryforwardImportError quickly", () => {
    const base = '{"schemaVersion":1,"x":';
    const hostile = [
      `${base}${nestedArrays(3000)}}`,
      `${base}${wideArray(12_000)}}`,
      `${base}"${"z".repeat(9000)}"}`,
      `${base}${wideObject(12_000)}}`,
    ];
    for (const text of hostile) {
      const start = performance.now();
      expect(() => parsePriorYearCarryforward(text)).toThrow(CarryforwardImportError);
      expect(() => parsePriorYearCarryforward(text)).toThrow(/complexity/);
      expect(performance.now() - start).toBeLessThan(MAX_MS);
    }
    let deep: unknown = 1;
    for (let i = 0; i < 5000; i++) deep = { a: deep };
    expect(() => parsePriorYearCarryforward({ schemaVersion: 1, x: deep })).toThrow(/complexity/);
    expect(() => parsePriorYearCarryforward("{oops")).toThrow(/Invalid prior-year carryforward JSON/);
  });

  it("Property 155: a valid carryforward payload still imports", () => {
    const parsed = parsePriorYearCarryforward(JSON.stringify({ schemaVersion: 1, shortTermLossCarryforwardCents: 1234 }));
    expect(parsed.carryforward.shortTermLossCarryforwardCents).toBe(1234);
  });
});
