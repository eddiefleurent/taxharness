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
        const complete = baseReturn({ ...missing, foreignGeneralIncomeCents: providedIncome, foreignGeneralExpensesCents: 0 });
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
        const complete = baseReturn({ ...missing, foreignBranchIncomeCents: providedIncome, foreignBranchExpensesCents: 0 });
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

  it("treats explicit top-level $0 foreignPassiveIncomeCents as complete even with 1099-DIV foreign tax paid and carryforward", () => {
    const readyInput = baseReturn({
      form1099Divs: [
        {
          id: "div-zero-passive",
          payer: "Global Fund",
          owner: "primary",
          box1aOrdinaryDividendsCents: dollars(5_000),
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: dollars(200),
        },
      ],
      foreignPassiveIncomeCents: 0,
      foreignGeneralIncomeCents: 0,
      foreignGeneralTaxPaidCents: dollars(200),
      priorForeignTaxCreditCarryforwardCents: dollars(550),
      priorForeignGeneralTaxCreditCarryforwardCents: dollars(550),
    });
    const result = calculateReturn(readyInput);
    assertReadyControl(readyInput, result);
  });
});
