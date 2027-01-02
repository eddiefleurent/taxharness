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
  extra?: { recipientName?: string; ownerHint?: "primary" | "spouse" },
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
});
