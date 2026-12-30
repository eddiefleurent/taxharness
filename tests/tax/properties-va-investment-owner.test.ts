import { expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const code = "VA_STA_INVESTMENT_OWNER_REQUIRED";

function investmentReturn(
  amount: number,
  kind: string,
  owner?: "primary" | "spouse" | "joint",
  status = "mfj",
  residency?: "nonresident" | "part_year",
) {
  const form = { id: "investment", payer: "Broker", owner };
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    state: "VA",
    partYearStates: residency
      ? [{ state: "VA", residency, residentDays: residency === "part_year" ? 183 : 0, stateSourceIncomeCents: d(50000) }]
      : undefined,
    primaryAge: 60,
    filingStatus: status,
    w2s: [
      ...(amount < 0 ? [{ id: "p", employer: "Other", owner: "primary", box1WagesCents: d(40000), box2FedWithheldCents: 0 }] : []),
      { id: "w", employer: "Employer", owner: status === "mfj" ? "spouse" : "primary", box1WagesCents: d(60000), box2FedWithheldCents: 0 },
    ],
    capitalLots:
      kind === "lot"
        ? [
            {
              id: "lot",
              source: "1099-b",
              broker: "Broker",
              description: "Shares",
              term: "long",
              proceedsCents: d(5000 + amount),
              costBasisCents: d(5000),
              owner,
            },
          ]
        : [],
    form1099Ints: kind === "interest" ? [{ ...form, box1InterestCents: d(amount) }] : [],
    form1099Divs:
      kind === "dividend" || kind === "distribution"
        ? [
            {
              ...form,
              box1aOrdinaryDividendsCents: kind === "dividend" ? d(amount) : 0,
              box2aCapitalGainDistCents: kind === "distribution" ? d(amount) : 0,
            },
          ]
        : [],
  });
  const result = calculateReturn(input);
  return {
    formName: result.stateReturns?.[0]?.formName,
    warnings: result.warnings.map((w) => w.code),
    reasons: filingReadiness(input, result).reasons.map((r) => r.code),
    spouseVagi: result.state.lines.find((l) => l.line === "17a")?.amountCents,
    sta: result.state.lines.find((l) => l.line === "17")?.amountCents,
  };
}

it("requires ownership when a spouse-only wage return could gain a Virginia spouse tax adjustment", () => {
  runProperty({
    name: "Virginia investment ownership",
    runs: 24,
    baseSeed: 76017,
    generate: (rng) => rng.int(4000, 30000),
    check: (amount) => {
      for (const kind of ["lot", "interest", "dividend", "distribution"]) {
        const primary = investmentReturn(amount, kind, "primary");
        const spouse = investmentReturn(amount, kind, "spouse");
        expect(primary.sta).toBeGreaterThan(0);
        expect(spouse.sta).toBe(0);
        const missing = investmentReturn(amount, kind);
        expect(missing.warnings).toContain(code);
        expect(missing.reasons).toContain(code);
        for (const explicit of [primary, spouse, investmentReturn(amount, kind, "joint")]) {
          expect(explicit.warnings).not.toContain(code);
        }
      }
    },
  });
});

it("ignores break-even lots and single filers", () => {
  expect(investmentReturn(0, "lot").warnings).not.toContain(code);
  expect(investmentReturn(5000, "lot", undefined, "single").warnings).not.toContain(code);
});

it("flags losses that change spouse VAGI even when the adjustment stays capped", () => {
  runProperty({
    name: "Virginia capital loss ownership",
    runs: 12,
    baseSeed: 76018,
    generate: (rng) => -rng.int(100, 2900),
    check: (loss) => {
      const primary = investmentReturn(loss, "lot", "primary");
      const spouse = investmentReturn(loss, "lot", "spouse");
      expect(primary.sta).toBe(spouse.sta);
      expect(primary.spouseVagi).not.toBe(spouse.spouseVagi);
      expect(investmentReturn(loss, "lot").reasons).toContain(code);
      expect(investmentReturn(loss, "lot", "joint").warnings).not.toContain(code);
    },
  });
});

it("requires investment ownership on Form 760PY but not Form 763 for the same joint capital gain", () => {
  runProperty({
    name: "Virginia spouse adjustment by residency",
    runs: 12,
    baseSeed: 763,
    generate: (rng) => rng.int(4000, 30000),
    check: (gain) => {
      const nonresident = investmentReturn(gain, "lot", undefined, "mfj", "nonresident");
      expect(nonresident.formName).toBe("Form 763");
      expect(nonresident.warnings).not.toContain(code);
      expect(nonresident.reasons).not.toContain(code);
      const partYear = investmentReturn(gain, "lot", undefined, "mfj", "part_year");
      expect(partYear.formName).toBe("Form 760PY");
      expect(partYear.warnings).toContain(code);
      expect(partYear.reasons).toContain(code);
    },
  });
});
