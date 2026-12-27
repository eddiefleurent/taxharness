import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";
import { runProperty } from "../helpers/property-harness.js";

const lot = {
  description: "ACME",
  dateAcquired: "2025-01-06",
  dateSold: "2025-03-10",
  proceedsCents: 900_000,
  costBasisCents: 800_000,
  source: "1099-b",
  broker: "Broker",
  term: "short",
};

const FAMILIES = [
  { group: "form1099Rs", withheld: "stateWithheldCents", row: { payer: "Plan", box1GrossDistributionCents: 900_000 } },
  { group: "form1099Necs", withheld: "stateWithheldCents", row: { payer: "Client", box1NonemployeeCompensationCents: 900_000 } },
  { group: "form1099Miscs", withheld: "stateWithheldCents", row: { payer: "Clinic", box3OtherIncomeCents: 900_000 } },
  { group: "form1099Ints", withheld: "box17StateWithholdingCents", row: { payer: "Bank", box1InterestCents: 900_000 } },
  { group: "form1099Divs", withheld: "box16StateWithholdingCents", row: { payer: "Fund", box1aOrdinaryDividendsCents: 900_000 } },
  { group: "form1099Gs", withheld: "box11StateWithholdingCents", row: { box1UnemploymentCents: 900_000 } },
  { group: "form1099Ks", withheld: "box8StateWithholdingCents", row: { box1aGrossAmountCents: 900_000 } },
  { group: "formW2Gs", withheld: "box15StateWithholdingCents", row: { box1GrossWinningsCents: 900_000 } },
  { group: "capitalLots", withheld: "box16StateWithholdingCents", row: lot },
] as const;

const BASE: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "NC" };

type Planted = "offender" | "withStateCode" | "nothingWithheld";

function plantedRows(rng: { int(min: number, max: number): number; pick<T>(items: readonly T[]): T }): Planted[] {
  return Array.from({ length: rng.int(0, 4) }, () => rng.pick(["offender", "withStateCode", "nothingWithheld"] as const));
}

describe("state withholding without a state code", () => {
  it("names the exact record of every offending 1099-family row, independent of message wording", () => {
    runProperty({
      name: "1099 state withholding targets",
      runs: 25,
      baseSeed: 0x5717_0001,
      generate: (rng) => FAMILIES.map(() => plantedRows(rng)),
      check: (plan) => {
        const input: Record<string, unknown> = { ...BASE };
        const expected: string[] = [];
        FAMILIES.forEach((family, f) => {
          input[family.group] = plan[f]!.map((planted, index) => {
            if (planted === "offender") expected.push(`review-field-${family.group}-${index}-state`);
            return {
              id: `${family.group}-${index}`,
              ...family.row,
              [family.withheld]: planted === "nothingWithheld" ? 0 : 1_000 + index,
              ...(planted === "withStateCode" ? { state: "NC" } : {}),
            };
          });
        });
        const draft = input as TaxReturnInputDraft;
        const result = calculateReturn(draft);
        const anchors = result.warnings
          .filter((warning) => warning.code === "FORM_1099_STATE_MISSING")
          .map((warning) => warningAnchor(warning.code, draft, warning.target));
        expect([...anchors].sort()).toEqual([...expected].sort());
        if (expected.length === 0) return;
        const readiness = filingReadiness(draft, result);
        const warnings = result.warnings.map((warning) =>
          warning.code === "FORM_1099_STATE_MISSING" ? { ...warning, message: "Choose a jurisdiction." } : warning,
        );
        const queue = buildReviewQueue({
          input: draft,
          result: { ...result, warnings },
          readiness,
          openFindings: [],
          audit: [],
          importWarnings: [],
        });
        expect(queue.items.find((item) => item.code === "FORM_1099_STATE_MISSING")?.anchor).toBe(expected[0]);
      },
    });
  });

  it("preserves the draft position of NY local conflicts across spouse filtering", () => {
    runProperty({
      name: "NY local withholding draft index",
      runs: 10,
      baseSeed: 0x5717_0003,
      generate: (rng) => rng.int(1, 4),
      check: (count) => {
        const row = { employer: "Acme", state: "NY", box1WagesCents: 5000000, box2FedWithheldCents: 0 };
        const result = calculateReturn({
          ...BASE,
          state: "NY",
          filingStatus: "mfs",
          nyLocalResidency: { nycFullYearResident: true },
          w2s: [
            ...Array.from({ length: count }, (_, i) => ({ ...row, id: String(i), owner: "spouse" as const })),
            {
              ...row,
              id: "filer",
              owner: "primary",
              box19LocalWithheldCents: 100000,
              box20LocalityName: "NYC",
              box19NycWithheldCents: 200000,
            },
          ],
        });
        const warning = result.warnings.find((item) => item.code === "NY_W2_LOCAL_WITHHOLDING_CONFLICT");
        expect(warning?.target?.index).toBe(count);
        expect(warning?.message).toContain(`W-2 #${count + 1} `);
      },
    });
  });

  it("points the W-2 advisory at the first W-2 whose withholding cannot be credited", () => {
    runProperty({
      name: "w2 withholding advisory target",
      runs: 30,
      baseSeed: 0x5717_0002,
      generate: (rng) => ({ before: plantedRows(rng).filter((planted) => planted !== "offender"), after: plantedRows(rng) }),
      check: ({ before, after }) => {
        const plan: Planted[] = [...before, "offender", ...after];
        const draft: TaxReturnInputDraft = {
          ...BASE,
          w2s: plan.map((planted, index) => ({
            id: `w2-${index}`,
            owner: "primary",
            employer: "Acme",
            box1WagesCents: 1_000_000,
            box2FedWithheldCents: 0,
            state: planted === "withStateCode" ? "NC" : "",
            box17StateWithheldCents: planted === "nothingWithheld" ? 0 : 1_000,
          })),
        };
        const advisory = calculateReturn(draft).warnings.find((warning) => warning.code === "W2_STATE_WITHHOLDING_WITHOUT_STATE");
        expect(advisory?.target).toEqual({ group: "w2s", index: before.length, field: "state" });
        expect(warningAnchor(advisory!.code, draft, advisory!.target)).toBe(`review-record-w2s-${before.length}`);
      },
    });
  });
});
