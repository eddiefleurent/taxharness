import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateForm461, taxParamsFor } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const THRESHOLDS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { mfj: 540_000_00, single: 270_000_00, hoh: 270_000_00, mfs: 270_000_00 },
  2023: { mfj: 578_000_00, single: 289_000_00, hoh: 289_000_00, mfs: 289_000_00 },
  2024: { mfj: 610_000_00, single: 305_000_00, hoh: 305_000_00, mfs: 305_000_00 },
  2025: { mfj: 626_000_00, single: 313_000_00, hoh: 313_000_00, mfs: 313_000_00 },
  2026: { mfj: 512_000_00, single: 256_000_00, hoh: 256_000_00, mfs: 256_000_00 },
};

const ONE_LINE_CUTOFFS: Record<TaxYear, number> = {
  2022: Number.POSITIVE_INFINITY,
  2023: Number.POSITIVE_INFINITY,
  2024: 152_500_00,
  2025: 156_500_00,
  2026: 128_000_00,
};

const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];

function draft(taxYear: TaxYear, filingStatus: FilingStatus): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 1_000_000_00, box2FedWithheldCents: 0 }],
    federalDependentCredits: { dependents: [] },
  };
}

function requiredFor(taxYear: TaxYear, filingStatus: FilingStatus, lossCents: number): boolean {
  const parsed = TaxReturnInputSchema.parse(draft(taxYear, filingStatus));
  return calculateForm461(
    parsed,
    taxParamsFor(taxYear, filingStatus),
    { scheduleCNetProfitCents: -lossCents, scheduleFNetProfitCents: 0, section475fTraderMtmOrdinaryCents: 0, form4797OrdinaryCents: 0 },
    makeLineMath("cents"),
  ).result.required;
}

describe("properties: Form 461 one-line filing trigger", () => {
  it("property: uses the published one-line cutoff for 2024 through 2026 across every filing status", () => {
    runProperty({
      name: "form-461-one-line-loss-trigger",
      runs: 200,
      baseSeed: 0x4610_2026,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(STATUSES),
        lossDollars: rng.int(0, 700_000),
      }),
      check: ({ taxYear, filingStatus, lossDollars }) => {
        const lossCents = lossDollars * 100;
        const threshold = THRESHOLDS[taxYear][filingStatus];
        const oneLineCutoff = ONE_LINE_CUTOFFS[taxYear];
        const parsed = TaxReturnInputSchema.parse(draft(taxYear, filingStatus));
        const evaluation = calculateForm461(
          parsed,
          taxParamsFor(taxYear, filingStatus),
          {
            scheduleCNetProfitCents: -lossCents,
            scheduleFNetProfitCents: 0,
            section475fTraderMtmOrdinaryCents: 0,
            form4797OrdinaryCents: 0,
          },
          makeLineMath("cents"),
        );
        expect(evaluation.result.excessBusinessLossCents).toBe(Math.max(0, lossCents - threshold));
        expect(evaluation.result.required, `${taxYear}/${filingStatus}/${lossDollars}`).toBe(
          lossCents > threshold || lossCents > oneLineCutoff,
        );
      },
    });
    for (const taxYear of [2024, 2025, 2026] as const) {
      for (const filingStatus of STATUSES) {
        const cutoff = ONE_LINE_CUTOFFS[taxYear];
        expect(requiredFor(taxYear, filingStatus, cutoff), `${taxYear}/${filingStatus} at cutoff`).toBe(false);
        expect(requiredFor(taxYear, filingStatus, cutoff + 1), `${taxYear}/${filingStatus} above cutoff`).toBe(true);
      }
    }
  });

  it("property: checks the one-line loss against every Form 461 line from 2024 and only the net loss before 2024", () => {
    runProperty({
      name: "form-461-one-line-loss-lines-and-years",
      runs: 120,
      baseSeed: 0x4610_2025,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        filingStatus: rng.pick(STATUSES),
        lossDollars: rng.int(0, 700_000),
        line: rng.pick(["scheduleC", "scheduleF", "scheduleE", "form4797", "section475"] as const),
      }),
      check: ({ taxYear, filingStatus, lossDollars, line }) => {
        const lossCents = lossDollars * 100;
        const threshold = THRESHOLDS[taxYear][filingStatus];
        const oneLineCutoff = ONE_LINE_CUTOFFS[taxYear];
        const parsed = TaxReturnInputSchema.parse(draft(taxYear, filingStatus));
        const amounts = {
          scheduleCNetProfitCents: line === "scheduleC" ? -lossCents : 0,
          scheduleFNetProfitCents: line === "scheduleF" ? -lossCents : 0,
          ...(line === "scheduleE" ? { scheduleEBusinessNetCents: -lossCents, scheduleECents: -lossCents } : {}),
          form4797OrdinaryCents: line === "form4797" || line === "section475" ? -lossCents : 0,
          section475fTraderMtmOrdinaryCents: line === "section475" ? -lossCents : 0,
        };
        const evaluation = calculateForm461(parsed, taxParamsFor(taxYear, filingStatus), amounts, makeLineMath("cents"));
        expect(evaluation.result.excessBusinessLossCents).toBe(Math.max(0, lossCents - threshold));
        expect(evaluation.result.required, `${taxYear}/${filingStatus}/${line}/${lossDollars}`).toBe(
          lossCents > threshold || lossCents > oneLineCutoff,
        );
      },
    });
  });

  it("keeps 2022 and 2023 on the net-loss test at the exact threshold", () => {
    for (const taxYear of [2022, 2023] as const) {
      for (const filingStatus of STATUSES) {
        const threshold = THRESHOLDS[taxYear][filingStatus];
        expect(requiredFor(taxYear, filingStatus, threshold), `${taxYear}/${filingStatus} at threshold`).toBe(false);
        expect(requiredFor(taxYear, filingStatus, threshold + 1), `${taxYear}/${filingStatus} above threshold`).toBe(true);
      }
    }
  });
});
