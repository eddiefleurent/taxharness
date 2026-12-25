import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES } from "../../src/tax/states/client.js";
import { RECIPROCAL_PAIRS, REVERSE_CREDIT_PAIRS } from "../../src/tax/states/other-state-credit-warnings.js";
import { STATE_VERIFICATION, stateVerification } from "../../src/tax/states/verification.js";

const knownDiscrepancySchema = z.strictObject({
  path: z.string().min(1),
  engineActualCents: z.number().int().safe(),
  reason: z.string().min(1),
});

const fixtureSchema = z
  .strictObject({
    id: z.string().min(1),
    sourceCitation: z
      .string()
      .regex(/(?:IRS Publication|IRS Instructions|IRS Form|VITA|instruction booklet|Form [A-Z0-9-]+)/i)
      .regex(/\b20\d{2}\b/)
      .regex(/(?:example|worksheet|page|line)/i)
      .regex(/https:\/\//),
    taxYear: z.union([z.literal(2022), z.literal(2023), z.literal(2024), z.literal(2025), z.literal(2026)]),
    frozenAt: z.iso.date(),
    input: TaxReturnInputSchema,
    expected: z.record(
      z.string().regex(/^(?:(?:federal|state|[a-z]{2})|stateReturns\.[A-Z]{2})(\.[A-Za-z][A-Za-z0-9]*)+Cents$/),
      z.number().int().safe(),
    ),
    expectedWarnings: z.array(z.string().min(1)).optional(),
    knownDiscrepancy: z.union([knownDiscrepancySchema, z.array(knownDiscrepancySchema).min(1)]).optional(),
  })
  .refine((item) => item.taxYear === item.input.taxYear && Object.keys(item.expected).length > 0);

type HoldoutFixture = z.infer<typeof fixtureSchema>;

function resolveExpectedPath(result: ReturnType<typeof calculateReturn>, path: string): unknown {
  const [section, ...rest] = path.split(".");
  let current: unknown;
  let keys = rest;
  if (section === "stateReturns") {
    const [stateCode, ...fieldPath] = rest;
    current = result.stateReturns?.find((entry) => entry.code === stateCode);
    keys = fieldPath;
  } else if (section === "federal" || section === "state") {
    current = Reflect.get(result, section);
  } else if (section && result.state.code.toLowerCase() === section) {
    current = result.state;
  } else {
    current = Reflect.get(result, section!);
  }
  for (const key of keys) {
    if (current === null || typeof current !== "object") return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}

function collectWarningCodes(result: ReturnType<typeof calculateReturn>): Set<string> {
  const codes = new Set<string>();
  for (const warning of result.warningSources?.multiState ?? []) codes.add(warning.code);
  for (const row of result.stateReturns ?? []) {
    for (const warning of row.warnings) codes.add(warning.code);
  }
  return codes;
}

function directedStatePairs(item: HoldoutFixture): Array<readonly [string, string]> {
  const entries = item.input.partYearStates ?? [];
  const residents = entries.filter((entry) => entry.residency !== "nonresident").map((entry) => entry.state);
  const nonresidents = entries.filter((entry) => entry.residency === "nonresident").map((entry) => entry.state);
  const pairs: Array<readonly [string, string]> = [];
  for (const resident of residents) {
    for (const nonresident of nonresidents) {
      pairs.push([resident, nonresident]);
    }
  }
  return pairs;
}

function undirectedPairKey(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function jsonFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? jsonFiles(path) : entry.isFile() && entry.name.endsWith(".json") ? [path] : [];
    })
    .sort();
}

function findStrippedInputKeys(raw: unknown, parsed: unknown, path = ""): string[] {
  if (raw === null || raw === undefined || typeof raw !== "object") return [];
  if (Array.isArray(raw)) {
    const parsedArr = Array.isArray(parsed) ? parsed : [];
    return raw.flatMap((entry, index) => findStrippedInputKeys(entry, parsedArr[index], `${path}[${index}]`));
  }
  const parsedObj = parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  const stripped: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const nextPath = path ? `${path}.${key}` : key;
    if (parsedObj === null || !Object.hasOwn(parsedObj, key)) {
      stripped.push(nextPath);
    } else {
      stripped.push(...findStrippedInputKeys(value, parsedObj[key], nextPath));
    }
  }
  return stripped;
}

const files = jsonFiles(join(process.cwd(), "tests/fixtures/holdout"));
const rawCasesByFile = new Map(files.map((file) => [file, JSON.parse(readFileSync(file, "utf8")) as unknown]));
const casesByFile = new Map(files.map((file) => [file, z.array(fixtureSchema).min(1).parse(rawCasesByFile.get(file))]));
const cases = [...casesByFile.values()].flat();

describe("frozen publication holdout", () => {
  it("contains uniquely identified cases without silently stripped input fields", () => {
    expect(files.length).toBeGreaterThan(0);
    expect(new Set(cases.map((item) => item.id)).size).toBe(cases.length);
    const strippedFindings: string[] = [];
    for (const file of files) {
      const rawEntries = rawCasesByFile.get(file);
      const parsedEntries = casesByFile.get(file) ?? [];
      if (!Array.isArray(rawEntries)) continue;
      for (let i = 0; i < parsedEntries.length; i++) {
        const rawInput = (rawEntries[i] as { input?: unknown } | undefined)?.input;
        const parsedEntry = parsedEntries[i];
        if (!parsedEntry) continue;
        const dropped = findStrippedInputKeys(rawInput, parsedEntry.input);
        if (dropped.length > 0) strippedFindings.push(`${parsedEntry.id}: ${dropped.join(", ")}`);
      }
    }
    expect(strippedFindings, "holdout fixture inputs must not contain unknown keys stripped by schema parsing").toEqual([]);
  });

  it("covers all 42 calculated states and both hoh and mfs statuses in state booklet fixtures", () => {
    const stateBookletDir = join(process.cwd(), "tests/fixtures/holdout/states");
    const multistateFile = join(stateBookletDir, "multistate-scenarios.json");
    const stateBookletCases = [...casesByFile.entries()]
      .filter(([file]) => file.startsWith(stateBookletDir) && file !== multistateFile)
      .flatMap(([, entries]) => entries);

    const statusesByState = new Map<string, Set<string>>();
    const coveredYears = new Set<number>();
    let hohCount = 0;
    let mfsCount = 0;
    let qssCount = 0;
    let creditCount = 0;
    let retirementCount = 0;
    let socialSecurityCount = 0;
    let localTaxCount = 0;

    for (const item of stateBookletCases) {
      const code = item.input.state;
      if (code === "none") continue;
      coveredYears.add(item.taxYear);
      const statuses = statusesByState.get(code) ?? new Set<string>();
      const effectiveStatus = item.input.qualifyingSurvivingSpouse ? "qss" : item.input.filingStatus;
      statuses.add(effectiveStatus);
      statusesByState.set(code, statuses);
      if (item.input.filingStatus === "hoh") hohCount += 1;
      if (item.input.filingStatus === "mfs") mfsCount += 1;
      if (item.input.qualifyingSurvivingSpouse) qssCount += 1;
      if (Object.keys(item.expected).some((k) => k.endsWith(".refundableCreditsCents"))) creditCount += 1;
      if ((item.input.form1099Rs?.length ?? 0) > 0) retirementCount += 1;
      if ((item.input.ssa1099s?.length ?? 0) > 0) socialSecurityCount += 1;
      if (Object.keys(item.expected).some((k) => k.endsWith(".localTaxCents"))) localTaxCount += 1;
    }

    const missingStates = CALCULATED_STATES.filter((code) => !statusesByState.has(code)).sort();
    expect(missingStates, `missing state booklet holdout fixtures: ${missingStates.join(", ")}`).toEqual([]);
    expect(statusesByState.has("WA"), "state booklet holdouts must include WA capital gains fixtures").toBe(true);
    expect(statusesByState.has("NH"), "state booklet holdouts must include NH DP-10 fixtures").toBe(true);
    expect([...coveredYears].sort((a, b) => a - b)).toEqual([2022, 2023, 2024, 2025, 2026]);
    expect(hohCount, "state booklet holdouts must include at least one hoh fixture").toBeGreaterThan(0);
    expect(mfsCount, "state booklet holdouts must include at least one mfs fixture").toBeGreaterThan(0);
    expect(qssCount, "state booklet holdouts must include at least one qss fixture").toBeGreaterThan(0);
    expect(creditCount, "state booklet holdouts must include state credit fixtures").toBeGreaterThan(0);
    expect(retirementCount, "state booklet holdouts must include retirement exclusion fixtures").toBeGreaterThan(0);
    expect(socialSecurityCount, "state booklet holdouts must include Social Security fixtures").toBeGreaterThan(0);
    expect(localTaxCount, "state booklet holdouts must include local tax fixtures").toBeGreaterThan(0);

    for (const code of [...CALCULATED_STATES, "NH", "WA"] as const) {
      expect(Object.hasOwn(STATE_VERIFICATION, code), `missing STATE_VERIFICATION entry for ${code}`).toBe(true);
      const record = stateVerification(code);
      expect(record.tier).not.toBe("unverified");
      expect(
        record.verifiedStatuses.some((status) => status !== "single"),
        `${code} must verify a non-single status`,
      ).toBe(true);
      const fixtureStatuses = statusesByState.get(code) ?? new Set<string>();
      for (const status of fixtureStatuses) {
        expect(record.verifiedStatuses, `${code} manifest missing booklet status ${status}`).toContain(status);
      }
      for (const status of record.verifiedStatuses) {
        if (record.filedGoldenStatuses.includes(status)) continue;
        expect(fixtureStatuses.has(status), `${code} manifest lists ${status} without a booklet fixture`).toBe(true);
      }
    }
  });

  it("covers all canonical reciprocal and directed reverse-credit pairs in multistate-scenarios.json", () => {
    const multistateFile = join(process.cwd(), "tests/fixtures/holdout/states/multistate-scenarios.json");
    const multistateCases = casesByFile.get(multistateFile) ?? [];
    expect(multistateCases.length).toBeGreaterThan(0);

    const coveredReciprocal = new Set<string>();
    const coveredReverseDirected = new Set<string>();
    let hasNonReciprocalDc = false;
    let standardOstcCount = 0;
    let livePtetCount = 0;
    let partYearMoveCount = 0;
    let knownDiscrepancyCount = 0;

    for (const item of multistateCases) {
      const pairs = directedStatePairs(item);
      const warnings = new Set(item.expectedWarnings ?? []);
      const hasDiscrepancy = item.knownDiscrepancy !== undefined;
      if (hasDiscrepancy) {
        knownDiscrepancyCount += Array.isArray(item.knownDiscrepancy) ? item.knownDiscrepancy.length : 1;
      }
      const hasLivePtet =
        item.input.k1s?.some((k1) =>
          k1.ptetElections?.some((election) => election.entityPtetPaidCents > 0 || election.ownerCreditCents > 0),
        ) ?? false;
      const partYearStates = item.input.partYearStates ?? [];
      const isPartYearMove = partYearStates.length >= 2 && partYearStates.every((entry) => entry.residency === "part_year");
      if (!hasDiscrepancy && hasLivePtet) livePtetCount += 1;
      if (!hasDiscrepancy && isPartYearMove) partYearMoveCount += 1;
      for (const [resident, nonresident] of pairs) {
        const key = undirectedPairKey(resident, nonresident);
        if (RECIPROCAL_PAIRS.has(key) && warnings.has("STATE_RECIPROCITY_REVIEW")) {
          coveredReciprocal.add(key);
        } else if (nonresident === "DC" && !RECIPROCAL_PAIRS.has(key) && warnings.has("STATE_RECIPROCITY_REVIEW")) {
          hasNonReciprocalDc = true;
        } else if (REVERSE_CREDIT_PAIRS.has(key) && warnings.has("STATE_REVERSE_CREDIT_REVIEW")) {
          coveredReverseDirected.add(`${resident}:${nonresident}`);
        } else if (!hasDiscrepancy && !RECIPROCAL_PAIRS.has(key) && !REVERSE_CREDIT_PAIRS.has(key) && nonresident !== "DC") {
          standardOstcCount += 1;
        }
      }
    }

    const missingReciprocal = [...RECIPROCAL_PAIRS].filter((pair) => !coveredReciprocal.has(pair)).sort();
    const missingReverse = [...REVERSE_CREDIT_PAIRS]
      .flatMap((pair) => {
        const [a, b] = pair.split(":");
        return [`${a}:${b}`, `${b}:${a}`];
      })
      .filter((directed) => !coveredReverseDirected.has(directed))
      .sort();

    expect(missingReciprocal, `missing RECIPROCAL_PAIRS fixtures: ${missingReciprocal.join(", ")}`).toEqual([]);
    expect(missingReverse, `missing directed REVERSE_CREDIT_PAIRS fixtures: ${missingReverse.join(", ")}`).toEqual([]);
    expect(hasNonReciprocalDc).toBe(true);
    expect(standardOstcCount).toBeGreaterThanOrEqual(6);
    expect(livePtetCount).toBeGreaterThanOrEqual(2);
    expect(partYearMoveCount).toBeGreaterThanOrEqual(1);
    expect(knownDiscrepancyCount).toBe(0);
  });

  it.each(cases)("$id", (item) => {
    const result = calculateReturn(item.input);
    expect(result.invariants).toEqual([]);
    const discrepancyList = Array.isArray(item.knownDiscrepancy)
      ? item.knownDiscrepancy
      : item.knownDiscrepancy
        ? [item.knownDiscrepancy]
        : [];
    const discrepancies = new Map<string, (typeof discrepancyList)[number]>();
    for (const entry of discrepancyList) {
      expect(discrepancies.has(entry.path), `duplicate knownDiscrepancy path ${entry.path}`).toBe(false);
      expect(Object.hasOwn(item.expected, entry.path), `knownDiscrepancy path ${entry.path} missing from expected`).toBe(true);
      discrepancies.set(entry.path, entry);
    }
    for (const [path, expected] of Object.entries(item.expected)) {
      const actual = resolveExpectedPath(result, path);
      const discrepancy = discrepancies.get(path);
      if (discrepancy) {
        expect(actual, `${path} (documented discrepancy: ${discrepancy.reason})`).toBe(discrepancy.engineActualCents);
        expect(actual, `${path} discrepancy must differ from statutory expected`).not.toBe(expected);
      } else {
        expect(actual, path).toBe(expected);
      }
    }
    if (item.expectedWarnings && item.expectedWarnings.length > 0) {
      const observedWarnings = collectWarningCodes(result);
      for (const code of item.expectedWarnings) {
        expect(observedWarnings.has(code), `missing expected warning ${code} (observed: ${[...observedWarnings].sort().join(", ")})`).toBe(
          true,
        );
      }
    }
  });
});
