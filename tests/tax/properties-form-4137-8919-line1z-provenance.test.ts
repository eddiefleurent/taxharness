import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS, mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;

function roundHalfUp(cents: number, wholeDollar: boolean): number {
  if (!wholeDollar) return cents;
  const neg = cents < 0;
  const rounded = Math.floor((Math.abs(cents) + 50) / 100) * 100;
  return neg && rounded !== 0 ? -rounded : rounded;
}

function parsePdfCents(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[$,\s]/g, "");
  const negative = cleaned.startsWith("(") && cleaned.endsWith(")");
  const body = negative ? cleaned.slice(1, -1) : cleaned;
  return Math.round(Number(body) * 100) * (negative ? -1 : 1);
}

describe("Form 4137 and Form 8919 line 1z provenance and receipts breakout", () => {
  it("breaks out Form 4137 (1c) and Form 8919 (1g) cleanly in line 1z provenance and receipts in cents and wholeDollar modes", () => {
    runProperty({
      name: "form-4137-8919-line1z-provenance-reconcile",
      runs: 80,
      baseSeed: 0x4137_8919,
      generate: (rng) => {
        const taxYear = rng.pick([2024, 2025, 2026] as const);
        const filingStatus = rng.pick(["single", "mfj", "mfs", "hoh"] as const);
        const roundingMode = rng.pick(["cents", "wholeDollar"] as const);
        const has4137 = rng.bool(0.75);
        const has8919 = rng.bool(0.75);
        const useCare = rng.bool(0.35);
        const useClergy = rng.bool(0.3);
        const w2WagesCents = rng.int(15_000, 95_000) * 100 + rng.int(0, 99);
        const pCash = has4137 ? rng.int(500, 8_000) * 100 + rng.int(0, 99) : 0;
        const pReported = has4137 ? rng.int(0, Math.floor(pCash / 2)) : 0;
        const pAllocated = has4137 && rng.bool(0.5) ? rng.int(100, 2_000) * 100 + rng.int(0, 99) : 0;
        const sCash = has4137 && rng.bool(0.5) ? rng.int(300, 4_000) * 100 + rng.int(0, 99) : 0;
        const sReported = sCash > 0 ? rng.int(0, Math.floor(sCash / 2)) : 0;
        const sAllocated = sCash > 0 && rng.bool(0.4) ? rng.int(50, 1_000) * 100 + rng.int(0, 99) : 0;
        const p8919A = has8919 ? rng.int(500, 9_000) * 100 + rng.int(0, 99) : 0;
        const p8919B = has8919 && rng.bool(0.4) ? rng.int(200, 5_000) * 100 + rng.int(0, 99) : 0;
        const s8919 = has8919 && rng.bool(0.5) ? rng.int(400, 6_000) * 100 + rng.int(0, 99) : 0;
        const codeA = rng.pick(["A", "C", "G", "H"] as const);
        const codeB = rng.pick(["A", "C", "G", "H"] as const);
        const codeS = rng.pick(["A", "C", "G", "H"] as const);
        const careBox10Cents = useCare ? rng.int(500, 4_000) * 100 + rng.int(0, 99) : 0;
        const clergyAllowanceCents = useClergy ? rng.int(10_000, 20_000) * 100 + rng.int(0, 99) : 0;
        const clergyExpensesCents = useClergy ? Math.max(0, clergyAllowanceCents - rng.int(500, 5_000) * 100) : 0;
        return {
          taxYear,
          filingStatus,
          roundingMode,
          has4137,
          has8919,
          w2WagesCents,
          pCash,
          pReported,
          pAllocated,
          sCash,
          sReported,
          sAllocated,
          p8919A,
          p8919B,
          s8919,
          codeA,
          codeB,
          codeS,
          careBox10Cents,
          clergyAllowanceCents,
          clergyExpensesCents,
          use4137Singleton: rng.bool(0.35),
          use8919EntriesAlias: rng.bool(0.35),
        };
      },
      check: (g) => {
        const wholeDollar = g.roundingMode === "wholeDollar";
        const r = (c: number) => roundHalfUp(c, wholeDollar);
        const isJoint = g.filingStatus === "mfj";
        const employers4137 = [
          ...(g.pCash > 0 || g.pAllocated > 0
            ? [
                {
                  employerName: "Secret Bistro Private Name",
                  owner: "primary" as const,
                  cashTipsReceivedCents: g.pCash,
                  tipsReportedToEmployerCents: g.pReported,
                  allocatedTipsCents: g.pAllocated,
                },
              ]
            : []),
          ...(g.sCash > 0 || g.sAllocated > 0
            ? [
                {
                  employerName: "Spouse Secret Diner Name",
                  owner: "spouse" as const,
                  cashTipsReceivedCents: g.sCash,
                  tipsReportedToEmployerCents: g.sReported,
                  allocatedTipsCents: g.sAllocated,
                },
              ]
            : []),
        ];
        const rows8919 = [
          ...(g.p8919A > 0
            ? [{ employerName: "Confidential Co A", owner: "primary" as const, reasonCode: g.codeA, totalWagesCents: g.p8919A }]
            : []),
          ...(g.p8919B > 0
            ? [{ employerName: "Confidential Co B", owner: "primary" as const, reasonCode: g.codeB, totalWagesCents: g.p8919B }]
            : []),
          ...(g.s8919 > 0
            ? [{ employerName: "Confidential Co S", owner: "spouse" as const, reasonCode: g.codeS, totalWagesCents: g.s8919 }]
            : []),
        ];
        const draft: TaxReturnInputDraft = {
          taxYear: g.taxYear,
          filingStatus: g.filingStatus,
          roundingMode: g.roundingMode,
          state: "none",
          primaryAge: 35,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Employer Corp",
              box1WagesCents: g.w2WagesCents,
              box2FedWithheldCents: d(4_000),
              box3SsWagesCents: g.w2WagesCents,
              ...(g.careBox10Cents > 0 ? { box10DependentCareBenefitsCents: g.careBox10Cents } : {}),
            },
          ],
          ...(g.has4137
            ? {
                form4137: g.use4137Singleton
                  ? {
                      owner: "primary" as const,
                      employerName: "Secret Bistro Private Name",
                      cashTipsReceivedCents: g.pCash,
                      tipsReportedToEmployerCents: g.pReported,
                      allocatedTipsCents: g.pAllocated,
                      ...(g.sCash > 0
                        ? {
                            employers: [
                              {
                                employerName: "Spouse Secret Diner Name",
                                owner: "spouse" as const,
                                cashTipsReceivedCents: g.sCash,
                                tipsReportedToEmployerCents: g.sReported,
                                allocatedTipsCents: g.sAllocated,
                              },
                            ],
                          }
                        : {}),
                    }
                  : { employers: employers4137 },
              }
            : {}),
          ...(g.has8919 ? { form8919: g.use8919EntriesAlias ? { entries: rows8919 } : { employers: rows8919 } } : {}),
          ...(g.clergyAllowanceCents > 0
            ? {
                clergyTax: {
                  owner: "primary" as const,
                  housingAllowanceCents: g.clergyAllowanceCents,
                  housingExpensesCents: g.clergyExpensesCents,
                },
              }
            : {}),
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);

        const expected1a = r(g.w2WagesCents);
        const pLine4 = g.has4137 ? r(Math.max(0, r(g.pCash) - r(g.pReported)) + r(g.pAllocated)) : 0;
        const sLine4 = g.has4137 && isJoint ? r(Math.max(0, r(g.sCash) - r(g.sReported)) + r(g.sAllocated)) : 0;
        const expected1c = r(pLine4 + sLine4);
        const expected1e = g.careBox10Cents > 0 ? r(g.careBox10Cents) : 0;
        const p8919Total = g.has8919 ? r(g.p8919A + g.p8919B) : 0;
        const s8919Total = g.has8919 && isJoint ? r(g.s8919) : 0;
        const expected1g = r(p8919Total + s8919Total);
        const expected1h = g.clergyAllowanceCents > 0 ? Math.max(0, r(g.clergyAllowanceCents) - r(g.clergyExpensesCents)) : 0;
        const expected1z = expected1a + expected1c + expected1e + expected1g + expected1h;

        expect(result.federal.wagesCents).toBe(expected1z);
        expect(result.federal.form4137?.unreportedTipsIncomeCents ?? 0).toBe(expected1c);
        expect(result.federal.form8919?.totalWagesCents ?? 0).toBe(expected1g);

        const F = g.taxYear === 2026 ? FORM_1040_2026_FIELDS : FORM_1040_FIELDS;
        const mapped1040 = g.taxYear === 2026 ? mapForm10402026Fields(input, result) : mapForm1040Fields(input, result);
        expect(parsePdfCents(mapped1040.text[F.line1aWages])).toBe(expected1a);
        expect(parsePdfCents(mapped1040.text[F.line1cTipIncome])).toBe(expected1c);
        expect(parsePdfCents(mapped1040.text[F.line1gForm8919Wages])).toBe(expected1g);
        expect(parsePdfCents(mapped1040.text[F.line1zTotalWages])).toBe(expected1z);

        const prov = buildReturnProvenance(input, result);
        const line1a = prov.federal.find((l) => l.line === "1a");
        const line1z = prov.federal.find((l) => l.line === "1z");
        expect(line1a?.amountCents).toBe(expected1a);
        expect(line1z?.amountCents).toBe(expected1z);
        expect(line1z?.steps.find((s) => s.ruleId === "1040.1z.wages")?.amountCents).toBe(expected1a);

        const step1c = line1z?.steps.find((s) => s.ruleId === "1040.1c.form-4137");
        const step1g = line1z?.steps.find((s) => s.ruleId === "1040.1g.form-8919");
        if (expected1c > 0) {
          expect(step1c?.amountCents).toBe(expected1c);
          expect(step1c?.citation).toContain("1c");
          expect(step1c?.citation).toContain("4137");
        } else {
          expect(step1c).toBeUndefined();
        }
        if (expected1g > 0) {
          expect(step1g?.amountCents).toBe(expected1g);
          expect(step1g?.citation).toContain("1g");
          expect(step1g?.citation).toContain("8919");
          const f8919FactsSum = (line1z?.given ?? [])
            .filter((fact) => fact.id.includes(":g:f8919."))
            .reduce((sum, fact) => sum + (fact.amountCents ?? 0), 0);
          expect(f8919FactsSum).toBe(expected1g);
        } else {
          expect(step1g).toBeUndefined();
        }

        const totalStep = line1z?.steps.find((s) => s.ruleId === "1040.1z.total");
        if (expected1c > 0 || expected1e > 0 || expected1g > 0 || expected1h > 0) {
          expect(totalStep?.amountCents).toBe(expected1z);
          const componentSum =
            (line1z?.steps.find((s) => s.ruleId === "1040.1z.wages")?.amountCents ?? 0) +
            (step1c?.amountCents ?? 0) +
            (line1z?.steps.find((s) => s.ruleId === "1040.1e.form-2441-part3")?.amountCents ?? 0) +
            (step1g?.amountCents ?? 0) +
            (line1z?.steps.find((s) => s.ruleId === "1040.1h.excess-allowance")?.amountCents ?? 0);
          expect(componentSum).toBe(expected1z);
        }

        const serializedProv = JSON.stringify(line1z);
        for (const secret of [
          "Secret Bistro Private Name",
          "Spouse Secret Diner Name",
          "Confidential Co A",
          "Confidential Co B",
          "Confidential Co S",
          "Synthetic Employer Corp",
        ]) {
          expect(serializedProv).not.toContain(secret);
        }

        const receipt1z = buildCalculationReceipts(input, result).receipts.find((x) => x.id === "f1040.1z");
        expect(receipt1z?.amountCents).toBe(expected1z);
        expect(receipt1z?.steps[0]?.amountCents).toBe(expected1a);
        const f4137Fact = receipt1z?.inputs.find((x) => x.factId === "f4137.unreported_tips");
        const f8919Fact = receipt1z?.inputs.find((x) => x.factId === "f8919.wages");
        if (expected1c > 0) expect(f4137Fact?.amountCents).toBe(expected1c);
        else expect(f4137Fact).toBeUndefined();
        if (expected1g > 0) expect(f8919Fact?.amountCents).toBe(expected1g);
        else expect(f8919Fact).toBeUndefined();

        const receiptStepSum = (receipt1z?.steps.slice(0, -1) ?? []).reduce((sum, s) => sum + s.amountCents, 0);
        expect(receiptStepSum).toBe(expected1z);
        expect(JSON.stringify(receipt1z)).not.toContain("Confidential Co");
        expect(JSON.stringify(receipt1z)).not.toContain("Secret Bistro");
      },
    });
  });

  it("reconciles two $1.50 and two $1.40 Form 8919 entries to line 1g in wholeDollar mode", () => {
    for (const [entryCents, expectedLine1g] of [
      [150, 300],
      [140, 300],
      [120, 200],
    ] as const) {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(40_000), box2FedWithheldCents: d(3_000) }],
        form8919: {
          employers: [
            { employerName: "Alpha LLC", owner: "primary", reasonCode: "G", totalWagesCents: entryCents },
            { employerName: "Beta LLC", owner: "primary", reasonCode: "H", totalWagesCents: entryCents },
          ],
        },
      });
      const result = calculateReturn(input);
      expect(result.federal.form8919?.totalWagesCents).toBe(expectedLine1g);
      const prov = buildReturnProvenance(input, result);
      const line1z = prov.federal.find((l) => l.line === "1z");
      const step1g = line1z?.steps.find((s) => s.ruleId === "1040.1g.form-8919");
      expect(step1g?.amountCents).toBe(expectedLine1g);
      const f8919Facts = (line1z?.given ?? []).filter((fact) => fact.id.includes(":g:f8919."));
      expect(f8919Facts.reduce((sum, fact) => sum + (fact.amountCents ?? 0), 0)).toBe(expectedLine1g);
      expect(JSON.stringify(line1z)).not.toContain("Alpha LLC");
      expect(JSON.stringify(line1z)).not.toContain("Beta LLC");
    }
  });
});
