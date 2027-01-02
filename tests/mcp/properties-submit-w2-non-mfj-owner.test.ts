import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { type FilingStatus, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const PRIMARY_NAME = "Jordan Primary";
const SPOUSE_NAME = "Alex Spouse";

function parseBody(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function makeEngineW2(
  employer: string,
  wagesCents: number,
  extra?: { recipientName?: string; ownerHint?: "primary" | "spouse"; owner?: "primary" | "spouse" },
): Record<string, unknown> {
  const ssWagesCents = Math.min(wagesCents, 17_610_000);
  return {
    employer,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: Math.round(wagesCents * 0.15),
    box3SsWagesCents: ssWagesCents,
    socialSecurityTaxWithheldCents: Math.round(ssWagesCents * 0.062),
    box5MedicareWagesCents: wagesCents,
    box6MedicareWithheldCents: Math.round(wagesCents * 0.0145),
    ...extra,
  };
}

function makeNativeW2(
  employer: string,
  wagesCents: number,
  extra?: { employeeName?: string; ownerHint?: "primary" | "spouse" },
): Record<string, unknown> {
  const ssWagesCents = Math.min(wagesCents, 17_610_000);
  const dollars = (cents: number) => (cents / 100).toFixed(2);
  return {
    payerOrEmployerName: employer,
    box1Wages: dollars(wagesCents),
    box2FedWithheld: dollars(Math.round(wagesCents * 0.15)),
    box3SsWages: dollars(ssWagesCents),
    box4SsWithheld: dollars(Math.round(ssWagesCents * 0.062)),
    box5MedicareWages: dollars(wagesCents),
    box6MedicareWithheld: dollars(Math.round(wagesCents * 0.0145)),
    ...extra,
  };
}

describe("non-MFJ engine W-2 owner preservation", () => {
  it("preserves spouse owner on TY2025 MFS engine W-2s via recipientName + spouseNames or ownerHint, excludes spouse wages, matches native W-2 tax, and warns", async () => {
    const primaryWagesCents = 10_000_000;
    const spouseWagesCents = 8_000_000;

    const nativeRes = parseBody(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "mfs",
        state: "none",
        primaryNames: [PRIMARY_NAME],
        spouseNames: [SPOUSE_NAME],
        documents: [
          {
            w2s: [
              makeNativeW2("Primary Corp", primaryWagesCents, { employeeName: PRIMARY_NAME }),
              makeNativeW2("Spouse Corp", spouseWagesCents, { employeeName: SPOUSE_NAME }),
            ],
          },
        ],
      }),
    );
    const nativeCalc = calculateReturn(TaxReturnInputSchema.parse(nativeRes.draft));

    const scenarios: ReadonlyArray<{
      label: string;
      primaryNames?: string[];
      spouseNames?: string[];
      spouseExtra: { recipientName?: string; ownerHint?: "spouse" };
    }> = [
      {
        label: "recipientName + spouseNames",
        primaryNames: [PRIMARY_NAME],
        spouseNames: [SPOUSE_NAME],
        spouseExtra: { recipientName: SPOUSE_NAME },
      },
      { label: "ownerHint", spouseExtra: { ownerHint: "spouse" } },
    ];

    for (const scenario of scenarios) {
      const submitted = await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "mfs",
        state: "none",
        ...(scenario.primaryNames ? { primaryNames: scenario.primaryNames } : {}),
        ...(scenario.spouseNames ? { spouseNames: scenario.spouseNames } : {}),
        documents: [
          {
            w2s: [
              makeEngineW2("Primary Corp", primaryWagesCents, { ownerHint: "primary" }),
              makeEngineW2("Spouse Corp", spouseWagesCents, scenario.spouseExtra),
            ],
          },
        ],
      });
      expect(submitted.isError).toBeUndefined();
      const body = parseBody(submitted);
      expect(body.needs_review).toEqual([]);

      const draftRows = (body.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean }> }).w2s;
      expect(draftRows[0]?.owner).toBe("primary");
      expect(draftRows[0]?.ownerUncertain).toBeUndefined();
      expect(draftRows[1]?.owner).toBe("spouse");
      expect(draftRows[1]?.ownerUncertain).toBeUndefined();

      const calc = calculateReturn(TaxReturnInputSchema.parse(body.draft));
      expect(calc.federal.agiCents).toBe(primaryWagesCents);
      expect(calc.federal.agiCents).toBe(nativeCalc.federal.agiCents);
      expect(calc.federal.totalTaxCents).toBe(nativeCalc.federal.totalTaxCents);
      expect(calc.federal.totalTaxCents).toBe(1_344_900);

      const spouseWarning = calc.warnings.find((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
      expect(spouseWarning?.code).toBe("SPOUSE_INCOME_ON_NON_JOINT_RETURN");
      expect(spouseWarning?.message).toContain("W-2 (1)");
      expect(spouseWarning?.target).toEqual({ group: "w2s", index: 1, field: "owner" });
    }
  });

  it("matches native W-2 tax and primary-only oracle across non-joint filing statuses and random wages", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "hoh", "mfs"),
        fc.integer({ min: 20_000, max: 160_000 }),
        fc.integer({ min: 10_000, max: 120_000 }),
        fc.boolean(),
        async (filingStatus, primaryDollars, spouseDollars, useNameMatch) => {
          const primaryCents = primaryDollars * 100;
          const spouseCents = spouseDollars * 100;

          const engineSubmit = parseBody(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus,
              state: "none",
              ...(useNameMatch ? { primaryNames: [PRIMARY_NAME], spouseNames: [SPOUSE_NAME] } : {}),
              documents: [
                {
                  w2s: [
                    makeEngineW2("Primary Co", primaryCents),
                    makeEngineW2("Spouse Co", spouseCents, useNameMatch ? { recipientName: SPOUSE_NAME } : { ownerHint: "spouse" }),
                  ],
                },
              ],
            }),
          );
          expect(engineSubmit.needs_review).toEqual([]);
          const rows = (engineSubmit.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean }> }).w2s;
          expect(rows[0]?.owner).toBe("primary");
          expect(rows[0]?.ownerUncertain).toBeUndefined();
          expect(rows[1]?.owner).toBe("spouse");
          expect(rows[1]?.ownerUncertain).toBeUndefined();

          const nativeSubmit = parseBody(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus,
              state: "none",
              ...(useNameMatch ? { primaryNames: [PRIMARY_NAME], spouseNames: [SPOUSE_NAME] } : {}),
              documents: [
                {
                  w2s: [
                    makeNativeW2("Primary Co", primaryCents),
                    makeNativeW2("Spouse Co", spouseCents, useNameMatch ? { employeeName: SPOUSE_NAME } : { ownerHint: "spouse" }),
                  ],
                },
              ],
            }),
          );

          const engineCalc = calculateReturn(TaxReturnInputSchema.parse(engineSubmit.draft));
          const nativeCalc = calculateReturn(TaxReturnInputSchema.parse(nativeSubmit.draft));
          const primaryOnlyCalc = calculateReturn(
            TaxReturnInputSchema.parse({
              taxYear: 2025,
              filingStatus,
              state: "none",
              w2s: [{ ...makeEngineW2("Primary Co", primaryCents), id: "w2-primary", owner: "primary" }],
            }),
          );

          expect(engineCalc.federal.agiCents).toBe(nativeCalc.federal.agiCents);
          expect(engineCalc.federal.totalTaxCents).toBe(nativeCalc.federal.totalTaxCents);
          expect(engineCalc.federal.totalTaxCents).toBe(primaryOnlyCalc.federal.totalTaxCents);
          expect(engineCalc.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("deduplicates an identical unnamed copy of a spouse W-2 on non-MFJ returns in both orders", async () => {
    const spouseWagesCents = 8_000_000;
    for (const filingStatus of ["single", "hoh", "mfs"] as const) {
      for (const unnamedFirst of [false, true]) {
        for (const mode of ["name", "hint"] as const) {
          const named = makeEngineW2(
            "Spouse Corp",
            spouseWagesCents,
            mode === "name" ? { recipientName: SPOUSE_NAME } : { ownerHint: "spouse" },
          );
          const unnamed = makeEngineW2("Spouse Corp", spouseWagesCents);
          const res = parseBody(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus,
              state: "none",
              ...(mode === "name" ? { primaryNames: [PRIMARY_NAME], spouseNames: [SPOUSE_NAME] } : {}),
              documents: [{ w2s: unnamedFirst ? [unnamed, named] : [named, unnamed] }],
            }),
          );
          const rows = (res.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean; box1WagesCents: number }> }).w2s;
          expect(rows).toHaveLength(1);
          expect(rows[0]?.owner).toBe("spouse");
          expect(rows[0]?.ownerUncertain).toBeUndefined();
          expect(res.deduplicatedCount).toBe(1);
          const calc = calculateReturn(TaxReturnInputSchema.parse(res.draft));
          expect(calc.federal.agiCents).toBe(0);
          expect(calc.federal.totalTaxCents).toBe(0);
          expect(calc.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
        }

        for (const mode of ["name", "hint"] as const) {
          const named = makeNativeW2(
            "Spouse Corp",
            spouseWagesCents,
            mode === "name" ? { employeeName: SPOUSE_NAME } : { ownerHint: "spouse" },
          );
          const unnamed = makeNativeW2("Spouse Corp", spouseWagesCents);
          const res = parseBody(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus,
              state: "none",
              ...(mode === "name" ? { primaryNames: [PRIMARY_NAME], spouseNames: [SPOUSE_NAME] } : {}),
              documents: [{ w2s: unnamedFirst ? [unnamed, named] : [named, unnamed] }],
            }),
          );
          const rows = (res.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean; box1WagesCents: number }> }).w2s;
          expect(rows).toHaveLength(1);
          expect(rows[0]?.owner).toBe("spouse");
          expect(rows[0]?.ownerUncertain).not.toBe(true);
          expect(res.deduplicatedCount).toBe(1);
          const calc = calculateReturn(TaxReturnInputSchema.parse(res.draft));
          expect(calc.federal.agiCents).toBe(0);
        }
      }
    }
  });

  it("preserves genuinely declared or resolved primary W-2s alongside an identical spouse W-2 on non-MFJ returns", async () => {
    const wagesCents = 8_000_000;
    const cases: ReadonlyArray<{
      primaryExtra: { recipientName?: string; ownerHint?: "primary"; owner?: "primary" };
      spouseExtra: { recipientName?: string; ownerHint?: "spouse" };
    }> = [
      { primaryExtra: { owner: "primary" }, spouseExtra: { recipientName: SPOUSE_NAME } },
      { primaryExtra: { owner: "primary" }, spouseExtra: { ownerHint: "spouse" } },
      { primaryExtra: { recipientName: PRIMARY_NAME }, spouseExtra: { recipientName: SPOUSE_NAME } },
      { primaryExtra: { ownerHint: "primary" }, spouseExtra: { recipientName: SPOUSE_NAME } },
      { primaryExtra: { ownerHint: "primary" }, spouseExtra: { ownerHint: "spouse" } },
    ];
    for (const c of cases) {
      for (const spouseFirst of [false, true]) {
        const primaryRow = makeEngineW2("Shared Corp", wagesCents, c.primaryExtra);
        const spouseRow = makeEngineW2("Shared Corp", wagesCents, c.spouseExtra);
        const res = parseBody(
          await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "mfs",
            state: "none",
            primaryNames: [PRIMARY_NAME],
            spouseNames: [SPOUSE_NAME],
            documents: [{ w2s: spouseFirst ? [spouseRow, primaryRow] : [primaryRow, spouseRow] }],
          }),
        );
        const rows = (res.draft as { w2s: Array<{ owner: string; box1WagesCents: number }> }).w2s;
        expect(rows).toHaveLength(2);
        expect(rows.map((r) => r.owner).sort()).toEqual(["primary", "spouse"]);
        const calc = calculateReturn(TaxReturnInputSchema.parse(res.draft));
        expect(calc.federal.agiCents).toBe(wagesCents);
        expect(calc.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
      }
    }
  });

  it("keeps primary fallback default for standalone and duplicate unmatched non-MFJ W-2s", async () => {
    const wagesCents = 6_500_000;
    for (const filingStatus of ["single", "hoh", "mfs"] as const) {
      for (const count of [1, 2]) {
        const rowsInput = Array.from({ length: count }, () => makeEngineW2("Solo Corp", wagesCents));
        const res = parseBody(
          await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus,
            state: "none",
            primaryNames: [PRIMARY_NAME],
            spouseNames: [SPOUSE_NAME],
            documents: [{ w2s: rowsInput }],
          }),
        );
        const rows = (res.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean }> }).w2s;
        expect(rows).toHaveLength(1);
        expect(rows[0]?.owner).toBe("primary");
        expect(rows[0]?.ownerUncertain).toBeUndefined();
        expect(res.deduplicatedCount).toBe(count - 1);
        const calc = calculateReturn(TaxReturnInputSchema.parse(res.draft));
        expect(calc.federal.agiCents).toBe(wagesCents);
        expect(calc.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
      }
    }
  });

  it("keeps one resolved W-2 when an unmatched copy was submitted in another batch", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("single", "mfs"),
        fc.constantFrom("primary", "spouse"),
        fc.integer({ min: 10_000, max: 160_000 }),
        fc.boolean(),
        fc.boolean(),
        async (filingStatus, owner, wagesCents, resolvedFirst, useNative) => {
          const makeW2 = useNative ? makeNativeW2 : makeEngineW2;
          const unmatched = makeW2("Synthetic Employer", wagesCents);
          const resolved = { ...unmatched, ownerHint: owner };
          const [first, second] = resolvedFirst ? [resolved, unmatched] : [unmatched, resolved];
          const args = { taxYear: 2025, filingStatus, state: "none" };
          const firstResult = parseBody(await dispatchLocalSubmitExtraction({ ...args, documents: [{ w2s: [first] }] }));
          const result = parseBody(
            await dispatchLocalSubmitExtraction({ ...args, draft: firstResult.draft, documents: [{ w2s: [second] }] }),
          );
          expect(result.draft).toMatchObject({ w2s: [{ owner, box1WagesCents: wagesCents }] });
        },
      ),
      { numRuns: 16 },
    );
  });

  it("conserves non-MFJ tax against primary-only oracle with duplicate spouse W-2 copies in random order", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "hoh", "mfs"),
        fc.integer({ min: 20_000, max: 160_000 }),
        fc.integer({ min: 10_000, max: 120_000 }),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 0, max: 2 }),
        async (filingStatus, primaryDollars, spouseDollars, useNameMatch, useNative, insertIndex) => {
          const primaryCents = primaryDollars * 100;
          const spouseCents = spouseDollars * 100;
          const primaryRow = useNative
            ? makeNativeW2("Primary Co", primaryCents, useNameMatch ? { employeeName: PRIMARY_NAME } : { ownerHint: "primary" })
            : makeEngineW2("Primary Co", primaryCents, useNameMatch ? { recipientName: PRIMARY_NAME } : { ownerHint: "primary" });
          const spouseNamed = useNative
            ? makeNativeW2("Spouse Co", spouseCents, useNameMatch ? { employeeName: SPOUSE_NAME } : { ownerHint: "spouse" })
            : makeEngineW2("Spouse Co", spouseCents, useNameMatch ? { recipientName: SPOUSE_NAME } : { ownerHint: "spouse" });
          const spouseUnnamed = useNative ? makeNativeW2("Spouse Co", spouseCents) : makeEngineW2("Spouse Co", spouseCents);
          const w2s = [primaryRow, spouseNamed];
          w2s.splice(insertIndex, 0, spouseUnnamed);

          const submitted = parseBody(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus,
              state: "none",
              ...(useNameMatch ? { primaryNames: [PRIMARY_NAME], spouseNames: [SPOUSE_NAME] } : {}),
              documents: [{ w2s }],
            }),
          );
          expect(submitted.deduplicatedCount).toBe(1);
          const rows = (submitted.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean }> }).w2s;
          expect(rows).toHaveLength(2);
          expect(rows.map((r) => r.owner).sort()).toEqual(["primary", "spouse"]);
          expect(rows.every((r) => r.ownerUncertain !== true)).toBe(true);

          const calc = calculateReturn(TaxReturnInputSchema.parse(submitted.draft));
          const oracle = calculateReturn(
            TaxReturnInputSchema.parse({
              taxYear: 2025,
              filingStatus,
              state: "none",
              w2s: [{ ...makeEngineW2("Primary Co", primaryCents), id: "w2-primary", owner: "primary" }],
            }),
          );
          expect(calc.federal.agiCents).toBe(primaryCents);
          expect(calc.federal.totalTaxCents).toBe(oracle.federal.totalTaxCents);
          expect(calc.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
        },
      ),
      { numRuns: 30 },
    );
  });
});
