import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { internationalTransferLines } from "../../src/tax/international-transfer-lines.js";
import { passThroughTransferLines } from "../../src/tax/pass-through-transfer-lines.js";
import { InternationalCard } from "../../src/ui/review/InternationalCard.js";
import { PassThroughCard } from "../../src/ui/review/PassThroughCard.js";
import { buildTraceIndex, mirrorTrace, traceForFormLine } from "../../src/ui/shared/form-preview-model.js";
import { formatCents } from "../../src/ui/shared/format-cents.js";
import { axeWcag21AaViolations } from "../helpers/axe-wcag.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

interface CardCase {
  wagesCents: number;
  seCents: number;
  housingCents: number;
  generalTaxCents: number;
  passiveTaxCents: number;
  accountCents: number;
}

const genCase = (rng: SeededRng): CardCase => ({
  wagesCents: rng.int(4_000_000, 25_000_000),
  seCents: rng.pick([0, rng.int(1_000_000, 9_000_000)]),
  housingCents: rng.int(0, 6_000_000),
  generalTaxCents: rng.pick([0, rng.int(100_000, 3_000_000)]),
  passiveTaxCents: rng.pick([0, rng.int(1_000, 200_000)]),
  accountCents: rng.pick([0, 900_000, 1_000_001, rng.int(1_000_000, 90_000_000)]),
});

function inputOf(c: CardCase) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
    form1099Divs: [
      {
        id: "d",
        payer: "Fund",
        box1aOrdinaryDividendsCents: 2_000_000,
        box7ForeignTaxPaidCents: c.passiveTaxCents,
        foreignPassiveIncomeCents: 2_000_000,
      },
    ],
    foreignGeneralIncomeCents: c.wagesCents,
    foreignGeneralTaxPaidCents: c.generalTaxCents,
    scheduleK1s: [
      {
        id: "k",
        entityName: "Harbor Partners",
        form: "1065",
        ordinaryBusinessCents: c.seCents,
        selfEmploymentEarningsCents: c.seCents,
        guaranteedPaymentsCents: 0,
        materialParticipation: true,
        qbiIncomeCents: c.seCents,
      },
    ],
    foreignEarnedIncome: [
      {
        qualifyingTest: "bona_fide_residence",
        qualifyingDays: 365,
        foreignEarnedWagesCents: c.wagesCents,
        housingExpensesCents: c.housingCents,
      },
    ],
    foreignAssets: {
      assets: c.accountCents > 0 ? [{ id: "a", countryCode: "NL", maxValueCents: c.accountCents, yearEndValueCents: 0 }] : [],
    },
  });
}

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("Workbench international and K-1 downstream cards", () => {
  it("opens a Glassbox trace for every amount either card offers to inspect", () => {
    runProperty<CardCase>({
      name: "international drill-down",
      runs: 20,
      baseSeed: 0x1d71,
      generate: genCase,
      check: (c) => {
        const input = inputOf(c);
        const result = calculateReturn(input);
        const index = buildTraceIndex(mirrorTrace(input, result));
        for (const [card, offered] of [
          [InternationalCard, internationalTransferLines(result.federal)],
          [PassThroughCard, passThroughTransferLines(result.federal)],
        ] as const) {
          const markup = renderToStaticMarkup(createElement(card, { federal: result.federal, onInspect: () => true }));
          expect(markup.match(/class="summary-inspect-btn pass-through-amount"/g) ?? []).toHaveLength(offered.length);
          for (const [form, line, , cents] of offered) {
            const trace = traceForFormLine(form, line, index);
            expect(trace?.form).toBe(form);
            expect(trace?.amountCents).toBe(cents);
          }
        }
      },
    });
  });

  it("shows the exclusion, the stacking amount and each filing answer with the engine's figures", () => {
    runProperty<CardCase>({
      name: "international card figures",
      runs: 20,
      baseSeed: 0x1d72,
      generate: genCase,
      check: (c) => {
        const result = calculateReturn(inputOf(c));
        const f2555 = result.federal.form2555;
        const body = text(renderToStaticMarkup(createElement(InternationalCard, { federal: result.federal })));
        expect(body).toContain(`Foreign earned income exclusion (line 42) ${formatCents(f2555?.foreignEarnedIncomeExclusionCents ?? 0)}`);
        expect(body).toContain(`Excluded income that sets the tax rate (line 2c) ${formatCents(f2555?.stackingCents ?? 0)}`);
        expect(body).toContain(`FinCEN Form 114 (FBAR) required ${c.accountCents > 1_000_000 ? "Yes" : "No"}`);
        expect(body).toContain(`Schedule B, line 7a foreign account ${c.accountCents > 0 ? "Yes" : "No"}`);
        const k1 = text(renderToStaticMarkup(createElement(PassThroughCard, { federal: result.federal })));
        if (c.seCents > 0) expect(k1).toContain(formatCents(c.seCents));
      },
    });
  });

  it("renders both cards with no WCAG 2.1 AA violations that axe-core can detect", async () => {
    for (const c of [
      {
        wagesCents: 15_000_000,
        seCents: 4_000_000,
        housingCents: 3_000_000,
        generalTaxCents: 900_000,
        passiveTaxCents: 40_000,
        accountCents: 2_500_000,
      },
      { wagesCents: 4_000_000, seCents: 0, housingCents: 0, generalTaxCents: 0, passiveTaxCents: 0, accountCents: 0 },
    ]) {
      const result = calculateReturn(inputOf(c));
      const markup = [InternationalCard, PassThroughCard]
        .map((card) => renderToStaticMarkup(createElement(card, { federal: result.federal, onInspect: () => true })))
        .join("");
      expect(await axeWcag21AaViolations(`<h2>Results</h2><section aria-label="Return results">${markup}</section>`)).toEqual([]);
    }
  });
});
