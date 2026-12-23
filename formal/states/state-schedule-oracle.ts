import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { calculateReturn } from "../../src/tax/engine.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import type { RoundingMode } from "../../src/tax/core/schemas.js";
import {
  applyMillionths, computeBracketTaxCents, computeProgressiveTaxCents, computeScheduledTaxCents,
  type ProgressiveBracket, type TaxScheduleBand,
} from "../../src/tax/states/brackets.js";

const rateDenominator = 1_000_000n;
const maxCents = Number.MAX_SAFE_INTEGER;
const modes = ["cents", "wholeDollar"] as const;
const adversarialCents = [0, 1, 2, 49, 50, 51, 99, 100, 101, 500, 5_000, 500_000, 2_500_000_000,
  ...Array.from({ length: 101 }, (_, index) => maxCents - index)];

export type Schedule =
  | { kind: "progressive"; brackets: readonly ProgressiveBracket[] }
  | { kind: "scheduled"; brackets: readonly TaxScheduleBand[] }
  | { kind: "rate"; rate: number };

function oracleRound(numerator: bigint, mode: RoundingMode): bigint {
  const unit = mode === "wholeDollar" ? 100n : 1n;
  const magnitude = numerator < 0n ? -numerator : numerator;
  const denominator = rateDenominator * unit;
  const quotient = magnitude / denominator;
  const rounded = magnitude % denominator >= denominator / 2n ? quotient + 1n : quotient;
  return (numerator < 0n ? -rounded : rounded) * unit;
}

function expectTax(actual: () => number, expected: bigint, trace: string): void {
  if (expected < -BigInt(maxCents) || expected > BigInt(maxCents)) {
    assert.throws(actual, RangeError, trace);
  } else {
    assert.equal(actual(), Number(expected), trace);
  }
}

function progressiveNumerator(income: bigint, brackets: readonly ProgressiveBracket[]): bigint {
  let result = 0n;
  for (const [index, bracket] of brackets.entries()) {
    const prevBracket = index === 0 ? undefined : brackets[index - 1];
    const from = prevBracket === undefined ? 0n : BigInt(prevBracket.upToCents);
    const to = Number.isFinite(bracket.upToCents) ? BigInt(bracket.upToCents) : income;
    const capped = income < to ? income : to;
    if (capped > from) result += (capped - from) * BigInt(bracket.rateMillionths);
  }
  return result;
}

export function verifySchedule(schedule: Schedule): number {
  let cases = 0;
  if (schedule.kind === "rate") {
    for (const mode of modes) for (const magnitude of adversarialCents) for (const sign of [-1, 1]) {
      const income = sign * magnitude;
      expectTax(
        () => applyMillionths(income, schedule.rate, makeLineMath(mode)),
        oracleRound(BigInt(income) * BigInt(schedule.rate), mode),
        `flat rate ${schedule.rate}, ${mode}, amount ${income}`,
      );
      cases++;
    }
    return cases;
  }

  const { brackets } = schedule;
  const edges = brackets.slice(0, -1).map(({ upToCents }) => upToCents);
  const rates = brackets.map(({ rateMillionths }) => rateMillionths);
  const amounts = new Set([-maxCents, -1, ...adversarialCents, ...edges.flatMap((edge) => [
    edge - 1, edge, edge + 1, edge + 100, edge + 10_000,
  ])]);
  for (const cents of amounts) {
    const trace = `${schedule.kind}, amount ${cents}, edges ${edges.join(",")}`;
    if (schedule.kind === "scheduled") {
      const index = schedule.brackets.findIndex(({ upToCents }) => cents <= upToCents);
      const band = schedule.brackets[index];
      if (band === undefined) throw new Error(`No scheduled band found for cents ${cents}`);
      const next = schedule.brackets[index + 1];
      const base = BigInt(band.baseTaxCents);
      const numerator = BigInt(Math.max(0, cents - (edges[index - 1] ?? 0))) * BigInt(band.rateMillionths);
      const amount = base + oracleRound(numerator, "cents");
      const ceiling = next ? BigInt(next.baseTaxCents) : amount;
      expectTax(() => computeScheduledTaxCents(cents, schedule.brackets), amount < ceiling ? amount : ceiling, trace);
      cases++;
      continue;
    }
    const numerator = progressiveNumerator(BigInt(cents), brackets);
    for (const mode of modes) {
      const expected = oracleRound(numerator, mode);
      expectTax(() => computeBracketTaxCents(cents, brackets, mode), expected, trace);
      if (edges.every((edge) => edge % 100 === 0)) {
        expectTax(() => computeProgressiveTaxCents(cents, edges.map((edge) => edge / 100), rates, mode), expected, trace);
      }
      cases++;
    }
    const expected = brackets.reduce((sum, bracket, index) => {
      const upper = Math.min(cents, bracket.upToCents);
      const width = Math.max(0, upper - (edges[index - 1] ?? 0));
      return sum + oracleRound(BigInt(width) * BigInt(bracket.rateMillionths), "cents");
    }, 0n);
    expectTax(() => computeBracketTaxCents(cents, brackets, "perBracket"), expected, trace);
    cases++;
  }
  return cases;
}

type ScheduleProbe = (schedule: Schedule) => void;

const anchors = [
  [/export function computeBracketTaxCents\([\s\S]*?\): number \{/, '{ kind: "progressive", brackets }'],
  [/export function computeScheduledTaxCents\([\s\S]*?\): number \{/, '{ kind: "scheduled", brackets: bands }'],
  [/export function applyMillionths\([\s\S]*?\): number \{/, '{ kind: "rate", rate: rateMillionths }'],
] as const;

export interface StateScheduleProbe {
  collect: (run: (calculate: typeof calculateReturn) => void) => Schedule[];
}

export async function buildStateScheduleProbeBundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [fileURLToPath(new URL("../../src/tax/engine.ts", import.meta.url))],
    target: "bun",
    plugins: [{
      name: "state-schedule-probe",
      setup(build) {
        build.onLoad({ filter: /[\\/]tax[\\/]states[\\/]brackets\.ts$/ }, async ({ path: filePath }) => {
          let contents = await Bun.file(filePath).text();
          for (const [anchor, value] of anchors) {
            assert.match(contents, anchor, "state schedule probe anchor drift");
            contents = contents.replace(anchor, (match) => `${match}\n globalThis.taxHarnessScheduleProbe?.(${value});\n`);
          }
          return { contents, loader: "ts" };
        });
        build.onLoad({ filter: /[\\/]tax[\\/]states[\\/]jurisdictions[\\/]or\.ts$/ }, async ({ path: filePath }) => {
          let contents = await Bun.file(filePath).text();
          const anchor = /export function orTaxCents\(taxableIncomeCents: number, brackets: readonly ProgressiveBracket\[\]\): number \{/;
          assert.match(contents, anchor, "state schedule probe anchor drift");
          contents = contents.replace(anchor, (match) => `${match}\n globalThis.taxHarnessScheduleProbe?.({ kind: "progressive", brackets });\n`);
          return { contents, loader: "ts" };
        });
      },
    }],
  });
  assert.ok(built.success && built.outputs.length === 1, "state schedule probe build failed");
  const bundlePath = path.join(os.tmpdir(), `taxharness-schedule-probe-${process.pid}-${randomUUID()}.mjs`);
  const output = built.outputs[0];
  if (output === undefined) throw new Error("state schedule probe build missing output");
  await Bun.write(bundlePath, output);
  return bundlePath;
}

export async function loadStateScheduleProbe(bundlePath: string): Promise<StateScheduleProbe> {
  const mod: unknown = await import(pathToFileURL(bundlePath).href);
  if (typeof mod !== "object" || mod === null || !("calculateReturn" in mod) || typeof mod.calculateReturn !== "function") {
    throw new Error("state schedule probe bundle missing calculateReturn");
  }
  const rawCalc = mod.calculateReturn;
  const calculator: typeof calculateReturn = (input) => rawCalc(input);
  return {
    collect(run) {
      const schedules = new Map<string, Schedule>();
      const probe: ScheduleProbe = (schedule) => schedules.set(JSON.stringify(schedule), schedule);
      Reflect.set(globalThis, "taxHarnessScheduleProbe", probe);
      try {
        run(calculator);
      } finally {
        Reflect.deleteProperty(globalThis, "taxHarnessScheduleProbe");
      }
      return [...schedules.values()];
    },
  };
}
