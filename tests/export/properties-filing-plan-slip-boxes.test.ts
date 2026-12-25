import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import type { FilingPlanField } from "../../src/export/filing-plan/filing-plan-types.js";
import { Form1099MiscSchema, Form1099NecSchema, FormSSA1099Schema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { Form1099RSchema } from "../../src/tax/core/schemas-form-5329.js";
import {
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  FormW2GSchema,
  W2Schema,
} from "../../src/tax/core/schemas-info-returns.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

interface SlipKind {
  list: string;
  prefix: string;
  section: string;
  schema: { shape: Record<string, unknown> };
  base: Record<string, unknown>;
  notABox: readonly string[];
}

const SLIPS: readonly SlipKind[] = [
  {
    list: "w2s",
    prefix: "W-2 #",
    section: "wages",
    schema: W2Schema,
    base: { owner: "primary", employer: "Synthetic Employer", state: "PA" },
    notABox: ["dependentCareBenefitsIncludedInBox1Cents", "qualifiedOvertimeCents"],
  },
  {
    list: "form1099Ints",
    prefix: "1099-INT #",
    section: "interest",
    schema: Form1099IntSchema,
    base: { payer: "Synthetic Bank", state: "PA" },
    notABox: [],
  },
  {
    list: "form1099Divs",
    prefix: "1099-DIV #",
    section: "dividends",
    schema: Form1099DivSchema,
    base: { payer: "Synthetic Fund", state: "PA" },
    notABox: [
      "inStateExemptInterestDividendsCents",
      "usTerritoryExemptInterestDividendsCents",
      "usTreasuryDividendCents",
      "foreignPassiveIncomeCents",
      "foreignQualifiedDividendsAndLtcgCents",
    ],
  },
  {
    list: "form1099Rs",
    prefix: "1099-R #",
    section: "retirement",
    schema: Form1099RSchema,
    base: { payer: "Synthetic Plan", state: "PA" },
    notABox: [
      "rolloverCents",
      "publicSafetyHealthInsurancePremiumsCents",
      "priorHomebuyerExclusionUsedCents",
      "priorDisasterExclusionUsedCents",
      "vestedPlanBalanceCents",
      "longTermCarePremiumsPaidCents",
    ],
  },
  { list: "ssa1099s", prefix: "SSA-1099 #", section: "retirement", schema: FormSSA1099Schema, base: {}, notABox: [] },
  {
    list: "form1099Necs",
    prefix: "1099-NEC #",
    section: "self_employment",
    schema: Form1099NecSchema,
    base: { payer: "Synthetic Client", state: "PA" },
    notABox: [],
  },
  { list: "form1099Ks", prefix: "1099-K #", section: "self_employment", schema: Form1099KSchema, base: { state: "PA" }, notABox: [] },
  { list: "form1099Gs", prefix: "1099-G #", section: "form_1099_g", schema: Form1099GSchema, base: { state: "PA" }, notABox: [] },
  {
    list: "form1099Miscs",
    prefix: "1099-MISC #",
    section: "form_1099_misc",
    schema: Form1099MiscSchema,
    base: { payer: "Synthetic Payer", state: "PA" },
    notABox: [],
  },
  { list: "formW2Gs", prefix: "W-2G #", section: "form_w2g", schema: FormW2GSchema, base: { state: "PA" }, notABox: [] },
];

const boxFields = (slip: SlipKind): string[] =>
  Object.keys(slip.schema.shape).filter((field) => field.endsWith("Cents") && !slip.notABox.includes(field));

function planItems(slips: Record<string, unknown>): { all: FilingPlanField[]; bySection: Map<string, FilingPlanField[]>; notes: string[] } {
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents", ...slips });
  const { sections } = buildFilingPlan(input, calculateReturn(input));
  return {
    all: sections.flatMap((section) => section.items),
    bySection: new Map(sections.map((section) => [section.id, section.items])),
    notes: sections.flatMap((section) => section.notes),
  };
}

const slipAmounts = (items: readonly FilingPlanField[], prefix: string): number[] =>
  items.filter((item) => item.label.startsWith(prefix) && item.amountCents !== undefined).map((item) => item.amountCents ?? 0);

const dollars = (cents: number): string => `$${Math.trunc(cents / 100).toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`;

describe("filing plan slip boxes", () => {
  it.each(SLIPS)("property: every nonzero $prefix box is listed once with exact cents and zeros are not", (slip) => {
    const fields = boxFields(slip);
    expect(fields.length).toBeGreaterThan(1);
    runProperty({
      name: `filing plan lists ${slip.prefix} boxes`,
      baseSeed: 20260101,
      runs: 25,
      generate: (rng) => {
        const amounts = new Set<number>();
        while (amounts.size < fields.length) amounts.add(rng.int(1, 9_999_999));
        const values = [...amounts];
        return Object.fromEntries(fields.map((field, index) => [field, rng.bool(0.6) ? (values[index] ?? 0) : 0]));
      },
      check: (boxes) => {
        const { all, bySection } = planItems({ [slip.list]: [{ id: "slip-1", ...slip.base, ...boxes }] });
        const listed = slipAmounts(all, slip.prefix);
        const expected = Object.values(boxes).filter((cents) => cents !== 0);
        expect([...listed].sort((a, b) => a - b)).toEqual([...expected].sort((a, b) => a - b));
        expect(slipAmounts(bySection.get(slip.section) ?? [], slip.prefix)).toEqual(listed);
        const rows = all.filter((item) => item.label.startsWith(slip.prefix));
        expect(new Set(rows.map((item) => item.label)).size).toBe(rows.length);
        for (const row of rows) if (row.amountCents !== undefined) expect(row.amountUsd).toBe(dollars(row.amountCents));
      },
    });
  });

  it("names the newly listed boxes by their printed box number", () => {
    const { all } = planItems({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Diner",
          box1WagesCents: 30_000_00,
          box2FedWithheldCents: 2_000_00,
          box7SocialSecurityTipsCents: 4_321_09,
          state: "PA",
          box18LocalWagesCents: 30_000_01,
          box19LocalWithheldCents: 1_125_07,
          box20LocalityName: "Philadelphia",
        },
      ],
      form1099Divs: [
        {
          id: "d1",
          payer: "Synthetic Fund",
          box1aOrdinaryDividendsCents: 900_00,
          box2aCapitalGainDistCents: 500_00,
          box2bUnrecap1250GainCents: 41_03,
          box2dCollectiblesGainCents: 22_07,
          box3NondividendDistributionsCents: 310_11,
        },
      ],
    });
    const cents = new Map(all.map((item) => [item.label, item.amountCents]));
    expect(cents.get("W-2 #1 (primary) Box 7 Social security tips")).toBe(4_321_09);
    expect(cents.get("W-2 #1 (primary) Box 18 Local wages")).toBe(30_000_01);
    expect(cents.get("W-2 #1 (primary) Box 19 Local withheld (Box 20 name is on the W-2)")).toBe(1_125_07);
    expect(cents.get("1099-DIV #1 Box 2b Unrecaptured section 1250 gain")).toBe(41_03);
    expect(cents.get("1099-DIV #1 Box 2d Collectibles (28%) gain")).toBe(22_07);
    expect(cents.get("1099-DIV #1 Box 3 Nondividend distributions")).toBe(310_11);
  });

  it("lists each locality and extra state row once, without its total or any Box 20 text", () => {
    const { all } = planItems({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 80_000_00,
          box2FedWithheldCents: 0,
          state: "OH",
          box19NycWithheldCents: 77_01,
          box19LocalWithheldCents: 300_03,
          localWithholdingRows: [
            { state: "OH", locality: "jane doe 123-45-6789", withheldCents: 100_01, wagesCents: 50_000_00 },
            { state: "OH", locality: "columbus", withheldCents: 200_02, wagesCents: 30_000_00 },
          ],
          additionalStates: [{ state: "NJ", withheldCents: 44_04, incomeCents: 9_000_00 }],
        },
      ],
    });
    const amounts = slipAmounts(all, "W-2 #1");
    expect([...amounts].sort((a, b) => a - b)).toEqual([44_04, 77_01, 100_01, 200_02, 9_000_00, 30_000_00, 50_000_00, 80_000_00]);
    const text = JSON.stringify(all);
    expect(text).not.toContain("jane doe");
    expect(text).not.toContain("123-45-6789");
    expect(all.find((item) => item.amountCents === 44_04)?.label).toBe("W-2 #1 (primary) Box 17 State withheld (NJ, state row 2)");
  });

  it("keeps an entered Box 19 total visible when it disagrees with the locality rows", () => {
    const { all } = planItems({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 10_000_00,
          box2FedWithheldCents: 0,
          state: "OH",
          box19LocalWithheldCents: 250_00,
          localWithholdingRows: [{ state: "OH", locality: "columbus", withheldCents: 200_00 }],
        },
      ],
    });
    expect(slipAmounts(all, "W-2 #1")).toEqual([10_000_00, 200_00, 250_00]);
    expect(all.find((item) => item.amountCents === 250_00)?.label).toContain("does not match the locality rows");
  });

  it("does not list NY pretax twice when Box 14 already carries the coded amount", () => {
    const w2 = {
      id: "w1",
      owner: "primary",
      employer: "Synthetic Agency",
      box1WagesCents: 60_000_00,
      box2FedWithheldCents: 0,
      state: "NY",
    };
    const coded = planItems({ w2s: [{ ...w2, box14Items: [{ code: "414H", amountCents: 1_800_00 }], box14NyPretaxCents: 1_800_00 }] });
    expect(slipAmounts(coded.all, "W-2 #1")).toEqual([60_000_00, 1_800_00]);
    const scalarOnly = planItems({ w2s: [{ ...w2, box14NyPretaxCents: 1_800_00 }] });
    expect(slipAmounts(scalarOnly.all, "W-2 #1")).toEqual([60_000_00, 1_800_00]);
  });

  it("says to enter a printed zero in 1099-R Box 2a instead of listing it as an amount", () => {
    const slip = { id: "r1", payer: "Synthetic Plan", box1GrossDistributionCents: 12_000_00, box7DistributionCode: "G" };
    const zero = planItems({ form1099Rs: [{ ...slip, box2aTaxableAmountCents: 0 }] });
    expect(slipAmounts(zero.all, "1099-R #1")).toEqual([12_000_00]);
    expect(zero.notes.some((note) => note.startsWith("1099-R #1: Box 2a is $0.00"))).toBe(true);
    const blank = planItems({ form1099Rs: [slip] });
    expect(blank.notes.some((note) => note.includes("Box 2a"))).toBe(false);
  });
});
