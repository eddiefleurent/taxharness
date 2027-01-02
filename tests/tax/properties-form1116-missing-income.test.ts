import { describe, expect, it } from "vitest";
import { EXPORT_BLOCKED_ERROR, evaluateExportGate } from "../../src/export/export-gate.js";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const dollars = (n: number): number => n * 100;

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  const filingStatus = overrides.filingStatus ?? "single";
  return cleanReturn({
    state: "none",
    federalDependentCredits: {
      primaryTin: "work_ssn",
      ...(filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
      specialSituations: false,
      dependents: [],
    },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state: "",
        box1WagesCents: dollars(200_000),
        box2FedWithheldCents: dollars(50_000),
      },
    ],
    ...overrides,
  });
}

function directCreditCapOracle(filingStatus: FilingStatus): number {
  return filingStatus === "mfj" ? 60_000 : 30_000;
}

function assertReadyControl(draft: TaxReturnInputDraft, result: ReturnType<typeof calculateReturn>): void {
  expect(result.invariants).toEqual([]);
  const readiness = filingReadiness(draft, result);
  expect(readiness.reasons.map((r) => r.code)).not.toContain("FTC_FORM_1116_REQUIRED");
  if ((draft.filingStatus === "single" || draft.filingStatus === "mfj") && draft.taxYear === 2025) {
    expect(readiness.status).toBe("ready");
    expect(evaluateExportGate(draft, result).ok).toBe(true);
  }
}

describe("Form 1116 missing category foreign-source income validation across all baskets", () => {
  it("property: blocks missing passive income when general income is active for both above-cap and below-cap passive tax", () => {
    runProperty({
      name: "missing passive income with active general basket",
      runs: 60,
      baseSeed: 0x1116_c001,
      generate: (rng) => {
        const filingStatus = rng.pick(FILING_STATUSES);
        const capCents = directCreditCapOracle(filingStatus);
        const belowCap = rng.bool(0.5);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus,
          passiveTaxCents: belowCap ? rng.int(100, capCents) : rng.int(capCents + 100, capCents + 250_000),
          passiveIncomeCents: rng.int(50_000, 1_500_000),
          generalIncomeCents: rng.int(100_000, 2_000_000),
          generalTaxCents: rng.int(10_000, 300_000),
        };
      },
      check: (c) => {
        const missing = baseReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          form1099Divs: [
            {
              id: "div-p",
              payer: "Global Fund",
              owner: "primary",
              box1aOrdinaryDividendsCents: c.passiveIncomeCents,
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: c.passiveTaxCents,
            },
          ],
          foreignGeneralIncomeCents: c.generalIncomeCents,
          foreignGeneralTaxPaidCents: c.generalTaxCents,
          foreignGeneralExpensesCents: 0,
        });
        const missingResult = calculateReturn(missing);
        expect(missingResult.invariants.map((v) => v.code)).toContain("FTC_FORM_1116_REQUIRED");
        const missingReadiness = filingReadiness(missing, missingResult);
        expect(missingReadiness.status).toBe("draft");
        expect(missingReadiness.reasons.map((r) => r.code)).toContain("FTC_FORM_1116_REQUIRED");
        const missingGate = evaluateExportGate(missing, missingResult);
        expect(missingGate.ok).toBe(false);
        if (!missingGate.ok) {
          expect(missingGate.response.status).toBe(422);
        }

        const complete = baseReturn({ ...missing, foreignPassiveIncomeCents: c.passiveIncomeCents });
        const completeResult = calculateReturn(complete);
        assertReadyControl(complete, completeResult);
      },
    });
  });

  it("property: blocks missing general income when general tax paid, scalar carryforward, or active vintage ledger is present", () => {
    runProperty({
      name: "missing general category income",
      runs: 60,
      baseSeed: 0x1116_c002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        source: rng.pick(["taxPaid", "scalarPrior", "vintagePrior"] as const),
        amountCents: rng.int(100, 300_000),
        explicitZeroControl: rng.bool(0.4),
        positiveIncomeCents: rng.int(100_000, 2_000_000),
      }),
      check: (c) => {
        const generalTrigger: Partial<TaxReturnInputDraft> =
          c.source === "taxPaid"
            ? { foreignGeneralTaxPaidCents: c.amountCents }
            : c.source === "scalarPrior"
              ? { priorForeignGeneralTaxCreditCarryforwardCents: c.amountCents }
              : { foreignTaxCreditVintages: [{ basket: "general", taxYear: c.taxYear - 2, amountCents: c.amountCents }] };

        const missing = baseReturn({ taxYear: c.taxYear, filingStatus: c.filingStatus, ...generalTrigger });
        const missingResult = calculateReturn(missing);
        expect(missingResult.invariants.map((v) => v.code)).toContain("FTC_FORM_1116_REQUIRED");
        expect(filingReadiness(missing, missingResult).status).toBe("draft");
        expect(evaluateExportGate(missing, missingResult).ok).toBe(false);

        const providedIncome = c.explicitZeroControl ? 0 : c.positiveIncomeCents;
        const complete = baseReturn({
          ...missing,
          foreignGeneralIncomeCents: providedIncome,
          foreignGeneralExpensesCents: 0,
          reviewedWarnings: ["FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW"],
        });
        const completeResult = calculateReturn(complete);
        assertReadyControl(complete, completeResult);
      },
    });
  });

  it("property: blocks missing foreign branch income when branch tax paid, scalar carryforward, or active vintage ledger is present", () => {
    runProperty({
      name: "missing foreign branch category income",
      runs: 60,
      baseSeed: 0x1116_c003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        source: rng.pick(["taxPaid", "scalarPrior", "vintagePrior"] as const),
        amountCents: rng.int(100, 300_000),
        explicitZeroControl: rng.bool(0.4),
        positiveIncomeCents: rng.int(100_000, 2_000_000),
      }),
      check: (c) => {
        const branchTrigger: Partial<TaxReturnInputDraft> =
          c.source === "taxPaid"
            ? { foreignBranchTaxPaidCents: c.amountCents }
            : c.source === "scalarPrior"
              ? { priorForeignBranchTaxCreditCarryforwardCents: c.amountCents }
              : { foreignTaxCreditVintages: [{ basket: "foreign_branch", taxYear: c.taxYear - 2, amountCents: c.amountCents }] };

        const missing = baseReturn({ taxYear: c.taxYear, filingStatus: c.filingStatus, ...branchTrigger });
        const missingResult = calculateReturn(missing);
        expect(missingResult.invariants.map((v) => v.code)).toContain("FTC_FORM_1116_REQUIRED");
        expect(filingReadiness(missing, missingResult).status).toBe("draft");
        expect(evaluateExportGate(missing, missingResult).ok).toBe(false);

        const providedIncome = c.explicitZeroControl ? 0 : c.positiveIncomeCents;
        const complete = baseReturn({
          ...missing,
          foreignBranchIncomeCents: providedIncome,
          foreignBranchExpensesCents: 0,
          reviewedWarnings: ["FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW"],
        });
        const completeResult = calculateReturn(complete);
        assertReadyControl(complete, completeResult);
      },
    });
  });

  it("property: blocks missing section 951A income when section 951A foreign tax is paid and accepts explicit zero or positive income", () => {
    runProperty({
      name: "missing section 951A category income",
      runs: 60,
      baseSeed: 0x1116_c004,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        taxPaidCents: rng.int(100, 300_000),
        explicitZeroControl: rng.bool(0.4),
        positiveIncomeCents: rng.int(100_000, 2_000_000),
      }),
      check: (c) => {
        const missing = baseReturn({ taxYear: c.taxYear, filingStatus: c.filingStatus, foreignSection951aTaxPaidCents: c.taxPaidCents });
        const missingResult = calculateReturn(missing);
        expect(missingResult.invariants.map((v) => v.code)).toContain("FTC_FORM_1116_REQUIRED");
        expect(filingReadiness(missing, missingResult).status).toBe("draft");
        expect(evaluateExportGate(missing, missingResult).ok).toBe(false);

        const providedIncome = c.explicitZeroControl ? 0 : c.positiveIncomeCents;
        const complete = baseReturn({ ...missing, foreignSection951aIncomeCents: providedIncome });
        const completeResult = calculateReturn(complete);
        assertReadyControl(complete, completeResult);
      },
    });
  });

  it("property: preserves direct-credit eligibility at or below statutory cap and ignores expired-only carryover ledgers", () => {
    runProperty({
      name: "direct credit control and expired-only vintages",
      runs: 60,
      baseSeed: 0x1116_c005,
      generate: (rng) => {
        const filingStatus = rng.pick(FILING_STATUSES);
        const capCents = directCreditCapOracle(filingStatus);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus,
          directTaxCents: rng.int(100, capCents),
          expiredBasket: rng.pick(["passive", "general", "foreign_branch"] as const),
          expiredAmountCents: rng.int(100, 200_000),
        };
      },
      check: (c) => {
        const directControl = baseReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          form1099Divs: [
            {
              id: "div-direct",
              payer: "Global Fund",
              owner: "primary",
              box1aOrdinaryDividendsCents: dollars(2_000),
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: c.directTaxCents,
            },
          ],
        });
        const directResult = calculateReturn(directControl);
        assertReadyControl(directControl, directResult);

        const expiredOnly = baseReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          foreignTaxCreditVintages: [{ basket: c.expiredBasket, taxYear: c.taxYear - 11, amountCents: c.expiredAmountCents }],
        });
        const expiredResult = calculateReturn(expiredOnly);
        assertReadyControl(expiredOnly, expiredResult);
      },
    });
  });

  it("blocks HTTP 422 export with deduplicated FTC_FORM_1116_REQUIRED when multiple baskets omit foreign-source income", async () => {
    const draft = baseReturn({
      form1099Divs: [
        {
          id: "div-p",
          payer: "Global Fund",
          owner: "primary",
          box1aOrdinaryDividendsCents: dollars(5_000),
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: dollars(500),
        },
      ],
      foreignGeneralTaxPaidCents: dollars(1_000),
      foreignBranchTaxPaidCents: dollars(800),
      foreignSection951aTaxPaidCents: dollars(400),
    });
    const result = calculateReturn(draft);
    expect(result.invariants.filter((v) => v.code === "FTC_FORM_1116_REQUIRED")).toHaveLength(4);
    const gate = evaluateExportGate(draft, result);
    expect(gate.ok).toBe(false);
    if (!gate.ok) {
      expect(gate.response.status).toBe(422);
      const body = await gate.response.json();
      expect(body.error).toBe(EXPORT_BLOCKED_ERROR);
      expect(body.status).toBe("draft");
      expect(body.reasons.map((r: { code: string }) => r.code)).toEqual(["FTC_FORM_1116_REQUIRED"]);
    }
  });

  it("property: explicit $0 passive income does not defer a direct credit when no other Form 1116 activity exists", () => {
    runProperty({
      name: "direct credit preserved with explicit zero passive income",
      runs: 50,
      baseSeed: 0x1116_c006,
      generate: (rng) => {
        const filingStatus = rng.pick(["single", "mfj"] as const);
        return { taxYear: rng.pick(TAX_YEARS), filingStatus, directTaxCents: rng.int(100, directCreditCapOracle(filingStatus)) };
      },
      check: (c) => {
        const expectedCredit = Math.round(c.directTaxCents / 100) * 100;
        const draft = baseReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          form1099Divs: [
            {
              id: "div-direct-zero",
              payer: "Global Fund",
              owner: "primary",
              box1aOrdinaryDividendsCents: dollars(5_000),
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: c.directTaxCents,
            },
          ],
          foreignPassiveIncomeCents: 0,
        });
        const result = calculateReturn(draft);
        expect(result.federal.foreignTaxCreditCents).toBe(expectedCredit);
        expect(result.federal.foreignTaxCreditCarryforwardOutCents).toBe(0);
        assertReadyControl(draft, result);
      },
    });
  });

  it("property: explicit $0 passive income above the direct-credit cap preserves carryforward instead of taking a direct credit", () => {
    const roundWholeDollar = (cents: number): number => Math.floor((cents + 50) / 100) * 100;
    runProperty({
      name: "explicit zero passive income above cap uses Form 1116 carryforward",
      runs: 50,
      baseSeed: 0x1116_c009,
      generate: (rng) => {
        const filingStatus = rng.pick(["single", "mfj"] as const);
        const capCents = directCreditCapOracle(filingStatus);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus,
          foreignTaxCents: capCents + rng.int(100, 500_000),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        };
      },
      check: (c) => {
        const expectedCarryforward = c.roundingMode === "wholeDollar" ? roundWholeDollar(c.foreignTaxCents) : c.foreignTaxCents;
        const draft = baseReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          form1099Divs: [
            {
              id: "div-direct-zero-above-cap",
              payer: "Global Fund",
              owner: "primary",
              box1aOrdinaryDividendsCents: dollars(5_000),
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: c.foreignTaxCents,
            },
          ],
          foreignPassiveIncomeCents: 0,
        });
        const result = calculateReturn(draft);
        expect(result.federal.foreignTaxCreditCents).toBe(0);
        expect(result.federal.foreignTaxCreditCarryforwardOutCents).toBe(expectedCarryforward);
        expect(result.federal.form1116?.carryforwardOutCents).toBe(expectedCarryforward);
        if (c.roundingMode === "wholeDollar") {
          assertReadyControl(draft, result);
        } else {
          expect(result.invariants).toEqual([]);
          expect(filingReadiness(draft, result).reasons.map((reason) => reason.code)).not.toContain("FTC_FORM_1116_REQUIRED");
        }
      },
    });
  });

  it("property: whole-dollar rounding of passive foreign tax matches whether missing passive income blocks export", () => {
    const roundWholeDollar = (cents: number): number => Math.floor((cents + 50) / 100) * 100;
    runProperty({
      name: "rounded passive foreign tax guard parity",
      runs: 50,
      baseSeed: 0x1116_c007,
      generate: (rng) =>
        Array.from({ length: rng.int(1, 3) }, (_, index) => ({
          kind: rng.pick(["div", "int"] as const),
          id: `slip-${index}`,
          cents: rng.int(1, 99),
        })),
      check: (slips) => {
        const totalRaw = slips.reduce((sum, slip) => sum + slip.cents, 0);
        const roundedTotal = roundWholeDollar(totalRaw);
        const draft = baseReturn({
          form1099Divs: slips
            .filter((slip) => slip.kind === "div")
            .map((slip) => ({
              id: slip.id,
              payer: "Global Fund",
              owner: "primary",
              box1aOrdinaryDividendsCents: dollars(1_000),
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: slip.cents,
            })),
          form1099Ints: slips
            .filter((slip) => slip.kind === "int")
            .map((slip) => ({
              id: slip.id,
              payer: "Global Bank",
              owner: "primary",
              box1InterestCents: dollars(1_000),
              box6ForeignTaxPaidCents: slip.cents,
            })),
          foreignGeneralIncomeCents: dollars(10_000),
          foreignGeneralExpensesCents: 0,
          foreignGeneralTaxPaidCents: dollars(500),
        });
        const result = calculateReturn(draft);
        const violations = result.invariants.filter((item) => item.code === "FTC_FORM_1116_REQUIRED");
        if (roundedTotal > 0) {
          expect(violations).toHaveLength(1);
          expect(filingReadiness(draft, result).status).toBe("draft");
          expect(evaluateExportGate(draft, result).ok).toBe(false);
        } else {
          expect(violations).toEqual([]);
          assertReadyControl(draft, result);
        }
      },
    });
  });

  it("property: whole-dollar rounding of category foreign tax matches missing-income violations for every basket", () => {
    const roundWholeDollar = (cents: number): number => Math.floor((cents + 50) / 100) * 100;
    runProperty({
      name: "rounded category foreign tax guard parity",
      runs: 60,
      baseSeed: 0x1116_c008,
      generate: (rng) => ({ generalCents: rng.int(1, 99), branchCents: rng.int(1, 99), section951aCents: rng.int(1, 99) }),
      check: (c) => {
        const expectedCount = [c.generalCents, c.branchCents, c.section951aCents].filter((cents) => roundWholeDollar(cents) > 0).length;
        const draft = baseReturn({
          foreignGeneralTaxPaidCents: c.generalCents,
          foreignBranchTaxPaidCents: c.branchCents,
          foreignSection951aTaxPaidCents: c.section951aCents,
        });
        const result = calculateReturn(draft);
        const violations = result.invariants.filter((item) => item.code === "FTC_FORM_1116_REQUIRED");
        expect(violations).toHaveLength(expectedCount);
        if (expectedCount > 0) {
          expect(filingReadiness(draft, result).status).toBe("draft");
          expect(evaluateExportGate(draft, result).ok).toBe(false);
        } else {
          assertReadyControl(draft, result);
        }
      },
    });
  });
});
