import { Window } from "happy-dom";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildCalculationReceipts, type CalculationReceipt } from "../../src/tax/receipts.js";
import { STATE_TAX_STATUTES, stateTaxStatutes } from "../../src/tax/state-citations.js";
import { ALL_FILING_STATES, CALCULATED_STATES, NO_INCOME_TAX_STATES } from "../../src/tax/states/registry.js";
import { CalculationReceiptsDrawer } from "../../src/ui/review/CalculationReceiptsDrawer.js";
import { makeRandomReturn, makeW2, runProperty } from "../helpers/property-harness.js";

function receiptById(receipts: readonly CalculationReceipt[], id: string): CalculationReceipt {
  const found = receipts.find((receipt) => receipt.id === id);
  if (!found) throw new Error(`Missing receipt ${id}`);
  return found;
}

describe("receipt statutory citations", () => {
  it("covers all 50 states and DC in STATE_TAX_STATUTES and attaches state statutes to calculated state receipts", () => {
    expect(ALL_FILING_STATES).toHaveLength(51);
    for (const code of ALL_FILING_STATES) {
      const entry = STATE_TAX_STATUTES[code];
      expect(entry.statute.trim().length).toBeGreaterThan(0);
      expect(stateTaxStatutes(code)).toEqual(entry);
    }
    expect(stateTaxStatutes("none")).toBeUndefined();

    for (const code of CALCULATED_STATES) {
      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: code,
        w2s: [
          { id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, state: code },
        ],
      };
      const result = calculateReturn(input);
      const bundle = buildCalculationReceipts(input, result);
      const stateReceipt = receiptById(bundle.receipts, `state.${code}`);
      const expectedStatute = STATE_TAX_STATUTES[code].statute;
      expect(stateReceipt.statute).toBe(expectedStatute);
      expect(stateReceipt.citation).toContain(expectedStatute);
      expect(stateReceipt.steps.length).toBeGreaterThan(0);
      for (const step of stateReceipt.steps) {
        expect(step.statute).toBe(expectedStatute);
      }
    }

    for (const code of NO_INCOME_TAX_STATES) {
      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: code,
        w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      };
      const result = calculateReturn(input);
      expect(result.state.status).toBe("no_income_tax");
      const bundle = buildCalculationReceipts(input, result);
      const stateReceipt = receiptById(bundle.receipts, `state.${code}`);
      const expectedStatute = STATE_TAX_STATUTES[code].statute;
      expect(stateReceipt.amountCents).toBe(0);
      expect(stateReceipt.statute).toBe(expectedStatute);
      expect(stateReceipt.citation).toContain(expectedStatute);
    }
  });

  it("cites SB 399 on Montana receipts only from 2024 onward", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const input: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "MT",
        w2s: [
          { id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, state: "MT" },
        ],
      };
      const bundle = buildCalculationReceipts(input, calculateReturn(input));
      const stateReceipt = receiptById(bundle.receipts, "state.MT");
      for (const text of [stateReceipt.statute, stateReceipt.citation]) {
        expect(text).toContain("§ 15-30-2103");
        if (taxYear < 2024) {
          expect(text).not.toContain("§ 15-30-2120");
          expect(text).not.toContain("SB 399");
        } else {
          expect(text).toContain("§ 15-30-2120");
          expect(text).toContain("SB 399");
        }
      }
    }
  });

  it("attaches ostcStatute to the other-state tax credit step on apportioned resident returns", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
      partYearStates: [
        { state: "NC", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
      ],
    };
    const bundle = buildCalculationReceipts(input, calculateReturn(input));
    const nc = receiptById(bundle.receipts, "state.NC");
    const ostcStep = nc.steps.find((step) => step.label === "Subtract credit for tax paid to other states");
    expect(ostcStep?.amountCents).toBeLessThan(0);
    expect(ostcStep?.statute).toBe(STATE_TAX_STATUTES.NC.ostcStatute);
  });

  it("attaches IRC statutory citations to all federal receipts and steps across randomized returns", () => {
    runProperty({
      name: "federal receipt statutory citations",
      baseSeed: 0x91c4,
      runs: 200,
      generate: (rng): TaxReturnInputDraft => {
        const base = makeRandomReturn(rng);
        return {
          ...base,
          w2s: [makeW2(rng, 1, "primary"), ...(base.w2s ?? [])],
          scheduleCNetProfitCents: rng.bool(0.5) ? rng.cents(5_000, 80_000) : 0,
        };
      },
      check: (input) => {
        const bundle = buildCalculationReceipts(input, calculateReturn(input));
        const federalReceipts = bundle.receipts.filter((receipt) => receipt.id.startsWith("f1040."));
        expect(federalReceipts).toHaveLength(8);
        for (const receipt of federalReceipts) {
          expect(receipt.statute).toMatch(/^IRC §/);
          for (const step of receipt.steps) {
            expect(step.statute).toMatch(/IRC §|Pub\. L\./);
          }
        }
      },
    });
  });

  it("cites specific IRC sections for Schedule C/SE/QBI, AMT, NIIT, Addl Medicare, credits, HSA, and OBBBA", () => {
    const complexInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Co",
          box1WagesCents: 28_000_000,
          box2FedWithheldCents: 2_000_000,
          box5MedicareWagesCents: 28_000_000,
        },
      ],
      isoBargainElementCents: 50_000_000,
      scheduleCNetProfitCents: 4_000_000,
      k1LongTermCapitalGainCents: 3_000_000,
      form1099Divs: [
        { id: "div-1", payer: "Synthetic Broker", box1aOrdinaryDividendsCents: 2_000_000, box1bQualifiedDividendsCents: 2_000_000 },
      ],
      hsa: { coverage: "self", directContributionsCents: 400_000, yearEndAccountValueCents: 500_000 },
    };
    const complexBundle = buildCalculationReceipts(complexInput, calculateReturn(complexInput));
    const f15 = receiptById(complexBundle.receipts, "f1040.15");
    const deductionStep = f15.steps.find((step) => step.label === "Subtract total deductions");
    expect(deductionStep?.statute).toContain("IRC § 199A");

    const obbbInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      primaryAge: 68,
      w2s: [{ id: "w-obbb", owner: "primary", employer: "Synthetic Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      obbbDeductions: { primaryAge65OrOlder: true },
    };
    const obbbBundle = buildCalculationReceipts(obbbInput, calculateReturn(obbbInput));
    const obbbF15 = receiptById(obbbBundle.receipts, "f1040.15");
    expect(obbbF15.steps.find((step) => step.label === "Subtract total deductions")?.statute).toContain("Pub. L. 119-21");

    const f11 = receiptById(complexBundle.receipts, "f1040.11");
    expect(f11.statute).toContain("223");

    const f16 = receiptById(complexBundle.receipts, "f1040.16");
    expect(f16.statute).toBe("IRC § 1(j), § 1(h)");
    expect(f16.steps.find((step) => step.label.startsWith("Preferential"))?.statute).toBe("IRC § 1(h)");

    const f24 = receiptById(complexBundle.receipts, "f1040.24");
    const stepStatutes = new Map(f24.steps.map((step) => [step.label, step.statute]));
    expect(stepStatutes.get("Alternative minimum tax (Form 6251)")).toBe("IRC § 55");
    expect(stepStatutes.get("Self-employment tax (Schedule SE)")).toBe("IRC § 1401");
    expect(stepStatutes.get("Net investment income tax (Form 8960)")).toBe("IRC § 1411");
    expect(stepStatutes.get("Additional Medicare tax (Form 8959)")).toBe("IRC § 3101(b)(2) & § 1401(b)(2)");
    expect(stepStatutes.get("Subtract Child and dependent care credit (Form 2441)")).toBe("IRC § 21");
    expect(stepStatutes.get("Subtract Child tax credit and credit for other dependents (Schedule 8812)")).toBe("IRC § 24");

    const creditsInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w2", owner: "primary", employer: "Synthetic Co", box1WagesCents: 2_500_000, box2FedWithheldCents: 100_000 }],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ qualifyingChildUnder17: true }] },
      form8863: { students: [{ id: "student-1", creditType: "aotc", qualifiedExpensesCents: 400_000 }] },
      saversCredit: { primary: { contributionsCents: 200_000 } },
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 700_000, aptcCents: 100_000 } },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true },
    };
    const creditsBundle = buildCalculationReceipts(creditsInput, calculateReturn(creditsInput));
    const creditsF24 = receiptById(creditsBundle.receipts, "f1040.24");
    const creditsSteps = new Map(creditsF24.steps.map((step) => [step.label, step.statute]));
    expect(creditsSteps.get("Subtract Education credits (Form 8863)")).toBe("IRC § 25A");

    const saversInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w-savers", owner: "primary", employer: "Synthetic Co", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
      saversCredit: { primary: { contributionsCents: 200_000 } },
    };
    const saversF24 = receiptById(buildCalculationReceipts(saversInput, calculateReturn(saversInput)).receipts, "f1040.24");
    expect(saversF24.steps.find((step) => step.label === "Subtract Retirement savings contributions credit (Form 8880)")?.statute).toBe(
      "IRC § 25B",
    );

    const balanceReceipt = receiptById(creditsBundle.receipts, "f1040.34_or_37");
    const totalPaymentsStep = balanceReceipt.steps.find((step) => step.label === "Total payments and refundable credits");
    expect(totalPaymentsStep?.statute).toContain("IRC § 32");
    expect(totalPaymentsStep?.statute).toContain("IRC § 36B");
    expect(totalPaymentsStep?.statute).toContain("IRC § 25A(i)");
  });

  it("renders step.statute visibly in CalculationReceiptsDrawer", async () => {
    const win = new Window({ url: "http://localhost:5173/" });
    const globals = {
      window: win,
      document: win.document,
      navigator: win.navigator,
      HTMLElement: win.HTMLElement,
      Element: win.Element,
      Node: win.Node,
      Event: win.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    let root: ReturnType<typeof import("react-dom/client")["createRoot"]> | undefined;
    try {
      for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
      const { createRoot } = await import("react-dom/client");
      const container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);

      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: "CA",
        w2s: [
          { id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 8_000_000, box2FedWithheldCents: 1_000_000, state: "CA" },
        ],
      };
      const result = calculateReturn(input);
      await act(async () => root!.render(createElement(CalculationReceiptsDrawer, { input, result })));
      const summary = container.querySelector<HTMLElement>('[data-testid="receipts-drawer"] > summary');
      if (!summary) throw new Error("Missing receipts drawer summary");
      await act(async () => summary.click());

      const statuteBadges = [...container.querySelectorAll(".receipt-step-statute")].map((el) => el.textContent);
      expect(statuteBadges).toContain("IRC § 61(a)(1)");
      expect(statuteBadges).toContain("Cal. Rev. & Tax. Code § 17041");
    } finally {
      try {
        if (root) await act(async () => root!.unmount());
        await win.happyDOM.close();
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });
});
