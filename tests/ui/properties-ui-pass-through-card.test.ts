import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { passThroughTransferLines } from "../../src/tax/pass-through-transfer-lines.js";
import { PassThroughCard } from "../../src/ui/review/PassThroughCard.js";
import { buildTraceIndex, mirrorTrace, traceForFormLine } from "../../src/ui/shared/form-preview-model.js";
import { formatCents } from "../../src/ui/shared/format-cents.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

interface CardCase {
  wagesCents: number;
  losses: { lossCents: number; material: boolean; form: "1065" | "1120S" }[];
  priorCreditCents: number;
}

function genCase(rng: SeededRng): CardCase {
  return {
    wagesCents: rng.int(5_000_000, 40_000_000),
    losses: Array.from({ length: rng.int(1, 3) }, () => ({
      lossCents: rng.int(100, 3_000_000),
      material: rng.bool(),
      form: rng.pick(["1065", "1120S"] as const),
    })),
    priorCreditCents: rng.bool() ? rng.int(1, 2_000_000) : 0,
  };
}

function inputOf(c: CardCase) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
    scheduleK1s: c.losses.map((l, i) => ({
      id: `k${i}`,
      entityName: `Entity ${i}`,
      form: l.form,
      ordinaryBusinessCents: -l.lossCents,
      materialParticipation: l.material,
    })),
    priorYearAmtCreditCents: c.priorCreditCents,
  });
}

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("Workbench pass-through card", () => {
  it("shows each K-1 loss through the basis, at-risk and passive limits with the expected amounts", () => {
    runProperty<CardCase>({
      name: "pass-through card",
      runs: 30,
      baseSeed: 0x7c01,
      generate: genCase,
      check: (c) => {
        const result = calculateReturn(inputOf(c));
        const markup = renderToStaticMarkup(createElement(PassThroughCard, { federal: result.federal, onInspect: () => true }));
        const body = text(markup);
        expect(markup.match(/data-testid="k1-waterfall-row"/g)).toHaveLength(c.losses.length);
        for (const [i, loss] of c.losses.entries()) {
          const suspended = loss.material ? 0 : loss.lossCents;
          const amounts = [loss.lossCents, loss.lossCents, loss.lossCents, suspended].map(formatCents).join(" ");
          expect(body).toContain(`Entity ${i} ${amounts}`);
          expect(markup).toContain(`aria-label="Inspect Schedule K-1 (Entity ${i}), Passive suspended: ${formatCents(suspended)}"`);
        }
        expect(markup.includes('data-testid="form-8801-summary"')).toBe(c.priorCreditCents > 0);
        if (c.priorCreditCents > 0) expect(body).toContain(formatCents(c.priorCreditCents));
      },
    });
  });

  it("opens a Glassbox trace for every amount the card offers to inspect", () => {
    runProperty<CardCase>({
      name: "pass-through drill-down",
      runs: 20,
      baseSeed: 0x7c02,
      generate: genCase,
      check: (c) => {
        const input = inputOf(c);
        const result = calculateReturn(input);
        const index = buildTraceIndex(mirrorTrace(input, result));
        const markup = renderToStaticMarkup(createElement(PassThroughCard, { federal: result.federal, onInspect: () => true }));
        const offered = passThroughTransferLines(result.federal);
        expect(markup.match(/class="summary-inspect-btn pass-through-amount"/g)).toHaveLength(offered.length);
        for (const [form, line, , cents] of offered) {
          const trace = traceForFormLine(form, line, index);
          expect(trace?.form).toBe(form);
          expect(trace?.amountCents).toBe(cents);
        }
      },
    });
  });

  it("renders nothing for a return without pass-through items", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      }),
    );
    expect(renderToStaticMarkup(createElement(PassThroughCard, { federal: result.federal }))).toBe("");
  });
});
