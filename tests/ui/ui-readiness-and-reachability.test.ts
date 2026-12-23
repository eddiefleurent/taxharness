import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import {
  CARRYOVER_LEDGER_REVIEWED_ANCHOR,
  NH_EXEMPT_MUNICIPAL_INTEREST_ANCHOR,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";
import { importCarryforwardJson } from "../../src/workspace/carryforward.js";

const dollars = (n: number): number => n * 100;

function base(state: TaxReturnInputDraft["state"] = "none", overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state,
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: state === "none" ? "NC" : state,
        box1WagesCents: dollars(90_000),
        box2FedWithheldCents: dollars(12_000),
        box16StateWagesCents: dollars(90_000),
        box17StateWithheldCents: state === "none" ? 0 : dollars(3_000),
      },
    ],
    ...overrides,
  };
}

const gate = (input: TaxReturnInputDraft) => filingReadiness(input, calculateReturn(input));

describe("Readiness blockers: NH_INTEREST_DIVIDENDS_TAX and CARRYOVER_REVIEW", () => {
  it("routes NH_INTEREST_DIVIDENDS_TAX to nhExemptMunicipalInterestCents and clears blocker to ready", () => {
    const initial = base("NH", {
      taxYear: 2024,
      form1099Ints: [{ id: "i1", payer: "Muni Bank", box1InterestCents: dollars(5_000), box8TaxExemptInterestCents: dollars(4_000) }],
    });
    const beforeGate = gate(initial);
    expect(beforeGate.status).toBe("draft");
    expect(beforeGate.reasons.map((r) => r.code)).toContain("NH_INTEREST_DIVIDENDS_TAX");
    expect(warningAnchor("NH_INTEREST_DIVIDENDS_TAX", initial)).toBe(NH_EXEMPT_MUNICIPAL_INTEREST_ANCHOR);

    const afterGate = gate({ ...initial, nhExemptMunicipalInterestCents: dollars(4_000) });
    expect(afterGate.reasons.map((r) => r.code)).not.toContain("NH_INTEREST_DIVIDENDS_TAX");
    expect(afterGate.status).toBe("ready");
  });

  it("routes CARRYOVER_REVIEW to the carryover ledger anchor and clears blocker when reviewed", () => {
    const ledger = {
      version: 1 as const,
      reviewed: false,
      sourceYear: 2024,
      provenance: "user_attested" as const,
      entries: [{ kind: "shortTerm" as const, amountCents: dollars(5_000), provenance: "user_attested" as const }],
      expectedDocuments: [{ form: "primaryW2" as const, issuer: "Acme" }],
      warnings: ["Verify opening short-term loss carryforward."],
    };
    const initial = base("none", { taxYear: 2025, carryoverLedger: ledger });
    const beforeGate = gate(initial);
    expect(beforeGate.status).toBe("draft");
    expect(beforeGate.reasons.map((r) => r.code)).toContain("CARRYOVER_REVIEW");
    expect(warningAnchor("CARRYOVER_REVIEW", initial)).toBe(CARRYOVER_LEDGER_REVIEWED_ANCHOR);

    const afterGate = gate({ ...initial, carryoverLedger: { ...ledger, reviewed: true } });
    expect(afterGate.reasons.map((r) => r.code)).not.toContain("CARRYOVER_REVIEW");
    expect(afterGate.status).toBe("ready");
  });

  it("hydrates carryoverLedger and foreignTaxCreditVintages during carryforward JSON import", () => {
    const target = base("none", { taxYear: 2026 });
    const payload = JSON.stringify({
      schemaVersion: 1,
      priorTaxYear: 2025,
      shortTermLossCarryforwardCents: dollars(2_500),
      foreignTaxCreditVintages: [{ taxYear: 2024, amountCents: dollars(600), basket: "passive" }],
    });
    const imported = importCarryforwardJson(target, payload);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.nextInput.carryoverLedger?.sourceYear).toBe(2025);
    expect(imported.nextInput.carryoverLedger?.reviewed).toBe(false);
    expect(imported.nextInput.carryoverLedger?.entries.some((e) => e.kind === "shortTerm" && e.amountCents === dollars(2_500))).toBe(true);
    expect(imported.nextInput.carryoverLedger?.entries.some((e) => e.kind === "ftcPassive" && e.originYear === 2024)).toBe(true);
    expect(imported.nextInput.foreignTaxCreditVintages).toEqual([{ taxYear: 2024, amountCents: dollars(600), basket: "passive" }]);
  });
});
