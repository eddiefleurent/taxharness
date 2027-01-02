import { describe, expect, it } from "vitest";
import manifest2025 from "../../config/forms-2025.manifest.json";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema, US_STATE_CODES } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildStateLines } from "../../src/tax/provenance/line-provenance-state.js";
import { PRIORITY_OFFICIAL_STATE_PDF_CODES, statePdfExportLabel, statePdfExportTier } from "../../src/tax/states/pdf-tier.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const WAGE_TAX_FREE = ["AK", "FL", "NV", "NH", "SD", "TN", "TX", "WA", "WY"];
const RECIPROCAL_WITH_PA = ["IN", "MD", "NJ", "OH", "VA", "WV"];

type W2Extras = Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]>;

const wageReturn = (residence: StateCode, workState: string, withheld: W2Extras = {}): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  state: residence,
  w2s: [{ id: "w2", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, state: workState, ...withheld }],
});

const mismatch = (draft: TaxReturnInputDraft) => calculateReturn(draft).warnings.filter((w) => w.code === "STATE_W2_STATE_MISMATCH");

describe("Cross-state W-2 warning false positives", () => {
  it("stays quiet for a work state without a wage tax unless something was withheld", () => {
    runProperty({
      name: "no-wage-tax work state",
      runs: 120,
      baseSeed: 0x61_0001,
      generate: (rng) => ({
        residence: rng.pick(["NC", "CA", "NY", "GA"] as const),
        work: rng.pick(WAGE_TAX_FREE),
        field: rng.pick(["box17StateWithheldCents", "box19LocalWithheldCents"]),
        cents: rng.int(1, 100_000),
      }),
      check: ({ residence, work, field, cents }) => {
        expect(mismatch(wageReturn(residence, work))).toEqual([]);
        expect(mismatch(wageReturn(residence, work, { [field]: cents }))).toHaveLength(1);
      },
    });
  });

  it("stays quiet for reciprocal and DC wages only when nothing was withheld", () => {
    for (const work of RECIPROCAL_WITH_PA) {
      expect(mismatch(wageReturn("PA", work))).toEqual([]);
      expect(mismatch(wageReturn("PA", work, { box17StateWithheldCents: 1_000 }))).toHaveLength(1);
    }
    for (const residence of US_STATE_CODES.filter((code) => code !== "DC")) {
      expect(mismatch(wageReturn(residence, "DC"))).toEqual([]);
    }
    expect(mismatch(wageReturn("NC", "VA"))).toHaveLength(1);
    expect(mismatch(wageReturn("PA", "NY"))).toHaveLength(1);
  });

  it("judges every state row on a multi-state W-2, whatever the row order", () => {
    runProperty({
      name: "multi-state W-2 rows",
      runs: 120,
      baseSeed: 0x61_0003,
      generate: (rng) => ({
        exempt: rng.pick([...WAGE_TAX_FREE, "DC", "NC"]),
        taxing: rng.pick(["NY", "VA", "CA", "GA"]),
        withheldCents: rng.pick([0, rng.int(1, 100_000)]),
      }),
      check: ({ exempt, taxing, withheldCents }) => {
        const taxingSecond = mismatch(wageReturn("NC", exempt, { additionalStates: [{ state: taxing, withheldCents }] }));
        const taxingFirst = mismatch(
          wageReturn("NC", taxing, { box17StateWithheldCents: withheldCents, additionalStates: [{ state: exempt, withheldCents: 0 }] }),
        );
        expect(taxingSecond).toHaveLength(1);
        expect(taxingSecond[0]?.message).toContain(`(${taxing})`);
        expect(taxingFirst).toEqual(taxingSecond);
        expect(mismatch(wageReturn("NC", exempt, { additionalStates: [{ state: "FL", withheldCents: 0 }] }))).toEqual([]);
      },
    });
  });

  it("counts withholding on additional-state and local rows of an otherwise exempt work state", () => {
    expect(mismatch(wageReturn("PA", "NJ", { additionalStates: [{ state: "NJ", withheldCents: 1_000 }] }))).toHaveLength(1);
    expect(mismatch(wageReturn("PA", "OH", { unallocatedLocalWithheldCents: 1_000 }))).toHaveLength(1);
    const localRow = (state: string) => ({
      box19LocalWithheldCents: 1_000,
      localWithholdingRows: [{ state, locality: "Local", withheldCents: 1_000 }],
    });
    expect(mismatch(wageReturn("PA", "OH", localRow("OH")))).toHaveLength(1);
    expect(mismatch(wageReturn("PA", "OH", localRow("PA")))).toEqual([]);
  });

  it("points at partYearStates instead of calling nonresident returns unsupported", () => {
    const [warning] = mismatch(wageReturn("NC", "VA"));
    expect(warning?.message).toContain("partYearStates");
    expect(warning?.message).not.toContain("not supported");
  });
});

const OFFICIAL_STATES_BY_YEAR: Readonly<Record<number, ReadonlySet<string>>> = {
  [manifest2025.taxYear]: new Set(Object.keys(manifest2025.states)),
};

describe("State PDF tier follows the tax year", () => {
  it("is official only for mapped states in supported years", () => {
    for (const taxYear of TAX_YEARS) {
      for (const code of US_STATE_CODES) {
        const expected = OFFICIAL_STATES_BY_YEAR[taxYear]?.has(code) ? "official" : "worksheet";
        expect(statePdfExportTier(code, "full_year", taxYear)).toBe(expected);
        expect(statePdfExportLabel(code, "full_year", taxYear)).toBe(expected === "official" ? "Official PDF" : "Filing worksheet PDF");
      }
    }
    expect(statePdfExportTier("NC", "full_year", 2025)).toBe("official");
    expect(statePdfExportTier("NC", "full_year", 2026)).toBe("worksheet");
  });
});

describe("State PDF export plan follows the return tax year", () => {
  it.each(["AZ", "WI", "MN", "KS", "IN", "MD", "MT", "AR", "NJ", "VA", "GA", "DE", "OH", "OK", "MO", "MI", "IA", "NE"] as const)(
    "plans %s as official in 2025 and worksheet in 2026",
    (state) => {
      for (const taxYear of [2025, 2026] as const) {
        const input: TaxReturnInputDraft = { taxYear, filingStatus: "single", state, roundingMode: "wholeDollar" };
        expect(planStatePdfExports(input, calculateReturn(input))).toMatchObject([
          { code: state, tier: taxYear === 2025 ? "official" : "worksheet" },
        ]);
      }
    },
  );

  it("plans state returns using the supported tax year and state mapping", () => {
    runProperty({
      name: "state pdf plan tier by tax year",
      runs: 80,
      baseSeed: 0x61_0004,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        code: rng.pick(PRIORITY_OFFICIAL_STATE_PDF_CODES),
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        wages: rng.int(2_000_000, 12_000_000),
      }),
      check: ({ taxYear, code, residency, wages }) => {
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: code,
          roundingMode: "wholeDollar",
          ...(residency === "full_year"
            ? {}
            : {
                partYearStates: [
                  { state: code, residency, stateSourceIncomeCents: wages, ...(residency === "part_year" ? { residentDays: 180 } : {}) },
                ],
              }),
          w2s: [
            {
              id: "w2",
              owner: "primary",
              employer: "E",
              box1WagesCents: wages,
              box2FedWithheldCents: 0,
              state: code,
              box16StateWagesCents: wages,
              box17StateWithheldCents: 100_000,
            },
          ],
        };
        const result = calculateReturn(input);
        const plans = planStatePdfExports(input, result).filter((plan) => plan.code === code);
        expect(plans, `${taxYear} ${code} ${residency}`).toHaveLength(1);
        const expectedTier = OFFICIAL_STATES_BY_YEAR[taxYear]?.has(code) ? "official" : "worksheet";
        expect(plans[0]?.tier, `${taxYear} ${code} ${residency}`).toBe(expectedTier);
        expect(plans[0]?.tier).toBe(statePdfExportTier(code, residency, taxYear));
      },
    });
  });
});

describe("State estimated payment provenance", () => {
  it("cites the input that actually supplied the computed amount", () => {
    runProperty({
      name: "estimated payment provenance",
      runs: 80,
      baseSeed: 0x61_0002,
      generate: (rng) => ({ legacy: rng.pick([0, rng.int(1, 900_000)]), map: rng.pick([undefined, 0, rng.int(1, 900_000)]) }),
      check: ({ legacy, map }) => {
        const input = TaxReturnInputSchema.parse({
          ...wageReturn("NC", "NC"),
          ncEstimatedPaymentsCents: legacy,
          ...(map === undefined ? {} : { stateEstimatedPaymentsCents: { NC: map } }),
        });
        const result = calculateReturn(input);
        const used = map ?? legacy;
        const source = map === undefined ? "input.ncEstimatedPaymentsCents" : "input.stateEstimatedPaymentsCents";
        expect(result.state.estimatedPaymentsCents).toBe(used);
        const payments = buildStateLines(input, result).NC?.find((row) => row.line === "payments");
        const facts = payments?.given.filter((fact) => fact.label === "State estimated payments entered") ?? [];
        expect(facts.map((fact) => [fact.source, fact.amountCents])).toEqual(used > 0 ? [[source, used]] : []);
      },
    });
  });
});
