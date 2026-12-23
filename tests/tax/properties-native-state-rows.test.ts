import { expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { collectNativePageWarnings } from "../../src/pipeline/native-pdf/native-page-warnings.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { stateWithholdingCentsForScheduleA } from "../../src/tax/index.js";
import { w2WithholdingForState } from "../../src/tax/states/brackets.js";
import { ncWithheldCents } from "../../src/tax/states/jurisdictions/nc.js";
import { runProperty } from "../helpers/property-harness.js";

function imported(key: string, row: object) {
  const { page } = normalizePageToCents(
    NativePageExtractionSchema.parse({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      [key]: [{ payerOrEmployerName: "Test", ...row }],
    }),
  );
  const batches = nativePageRecords(page, "doc");
  expect(batches[0]?.records).toHaveLength(1);
  return {
    input: TaxReturnInputSchema.parse({ taxYear: 2025, [key]: batches[0]?.records }),
    warnings: collectNativePageWarnings(page, 2025).map((w) => w.code),
  };
}
const math = makeLineMath("cents");
const states = [
  { state: "CA", stateTaxWithheld: "11.11" },
  { state: "NC", stateTaxWithheld: "22.22" },
  { state: "NC", stateTaxWithheld: "1.01" },
  { state: "NY", stateTaxWithheld: "3.33" },
];
it.each([
  ["form1099Ints", { box1Interest: "500" }],
  ["form1099Divs", { box1aOrdinaryDividends: "500" }],
  ["form1099Rs", { box1GrossDistribution: "500", box7DistributionCode: "7" }],
  ["form1099Necs", { box1NonemployeeComp: "500" }],
  ["form1099Miscs", { box3OtherIncome: "500" }],
  ["form1099Gs", { box1Unemployment: "500" }],
  ["form1099Ks", { box1aGrossAmount: "500", state: "CA", box8StateWithheld: "11.11" }],
  ["formW2Gs", { box1GrossWinnings: "500", state: "CA", box15StateWithheld: "11.11" }],
] as const)("credits each printed row once on %s", (key, fields) => {
  for (const rows of [states, [...states].reverse()]) {
    const { input, warnings } = imported(key, { ...fields, states: rows });
    expect(warnings).toContain("form_1099_multi_state");
    expect(ncWithheldCents(input, math)).toBe(2323);
    expect(w2WithholdingForState(input, "CA", math)).toBe(1111);
    expect(w2WithholdingForState(input, "NY", math)).toBe(333);
    expect(stateWithholdingCentsForScheduleA(input, "single")).toBe(3767);
  }
});
it("keeps separate scalar and nested K jurisdictions", () => {
  const { input, warnings } = imported("form1099Ks", {
    box1aGrossAmount: "500",
    state: "NC",
    box8StateWithheld: "7.45",
    states: states.slice(0, 1),
  });
  expect(warnings).toContain("form_1099_multi_state");
  expect(ncWithheldCents(input, math)).toBe(745);
  expect(stateWithholdingCentsForScheduleA(input, "single")).toBe(1856);
});
it.each([true, false])("keeps W-2 local and state payments separate with multiple states %s", (multi) => {
  const { input, warnings } = imported("w2s", {
    box1Wages: "1000",
    states: [
      { box15State: "CA", box17StateWithheld: "11.11" },
      ...(multi ? [{ box15State: "NC", box17StateWithheld: "22.22", box16StateWages: "600" }] : []),
    ],
    locals: [
      { box20LocalityName: "Philadelphia", box19LocalWithheld: "4.44" },
      { box20LocalityName: "NYC", box19LocalWithheld: "5.55" },
      { box19LocalWithheld: "1.01" },
    ],
  });
  expect(warnings).toContain("w2_local_withholding");
  expect(input.w2s[0]?.box1WagesCents).toBe(100000);
  expect(ncWithheldCents(input, math)).toBe(multi ? 2222 : 0);
  expect(stateWithholdingCentsForScheduleA(input, "single")).toBe(multi ? 4433 : 2211);
});

it("property: Schedule A uses structured local withholding rows instead of Box 19 when both are present", () => {
  runProperty({
    name: "schedule-a-local-row-precedence",
    runs: 120,
    baseSeed: 0x51a7_0001,
    generate: (rng) => ({
      stateWithheld: rng.cents(0, 500),
      additionalWithheld: rng.cents(0, 500),
      legacyLocal: rng.bool() ? rng.cents(0, 500) : undefined,
      row1: rng.cents(0, 500),
      row2: rng.cents(0, 500),
      nyc: rng.cents(0, 200),
      yonkers: rng.cents(0, 200),
      unallocated: rng.cents(0, 200),
      hasRows: rng.bool(),
    }),
    check: (c) => {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "OH",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Acme",
            box1WagesCents: 10_000_000,
            box2FedWithheldCents: 0,
            state: "OH",
            box16StateWagesCents: 10_000_000,
            box17StateWithheldCents: c.stateWithheld,
            additionalStates: [{ state: "PA", withheldCents: c.additionalWithheld }],
            ...(c.hasRows
              ? {
                  localWithholdingRows: [
                    { state: "OH", locality: "columbus", withheldCents: c.row1 },
                    { state: "PA", locality: "philadelphia", withheldCents: c.row2 },
                  ],
                }
              : {}),
            ...(c.legacyLocal === undefined ? {} : { box19LocalWithheldCents: c.legacyLocal }),
            ...(c.nyc > 0 ? { box19NycWithheldCents: c.nyc } : {}),
            ...(c.yonkers > 0 ? { box19YonkersWithheldCents: c.yonkers } : {}),
            ...(c.unallocated > 0 ? { unallocatedLocalWithheldCents: c.unallocated } : {}),
          },
        ],
      });
      const localCents = c.hasRows ? c.row1 + c.row2 : (c.legacyLocal ?? 0);
      expect(stateWithholdingCentsForScheduleA(input, "mfj")).toBe(
        c.stateWithheld + c.additionalWithheld + localCents + c.nyc + c.yonkers + c.unallocated,
      );
    },
  });
});

it("property: Schedule A counts NYC and Yonkers withholding once when a local row repeats the dedicated field", () => {
  runProperty({
    name: "schedule-a-ny-local-row-counted-once",
    runs: 80,
    baseSeed: 0x51a7_0002,
    generate: (rng) => ({
      city: rng.pick([
        { locality: "NYC", field: "box19NycWithheldCents" },
        { locality: "New York City", field: "box19NycWithheldCents" },
        { locality: "Yonkers", field: "box19YonkersWithheldCents" },
      ] as const),
      cityWithheld: rng.cents(1, 500),
      otherWithheld: rng.cents(0, 500),
      repeatsRow: rng.bool(),
      repeatsField: rng.bool(),
    }),
    check: ({ city, cityWithheld, otherWithheld, repeatsRow, repeatsField }) => {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "NY",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Acme",
            box1WagesCents: 10_000_000,
            box2FedWithheldCents: 0,
            state: "NY",
            localWithholdingRows: [
              { state: "PA", locality: "philadelphia", withheldCents: otherWithheld },
              ...(repeatsRow ? [{ state: "NY", locality: city.locality, withheldCents: cityWithheld }] : []),
            ],
            ...(repeatsField ? { [city.field]: cityWithheld } : {}),
          },
        ],
      });
      expect(stateWithholdingCentsForScheduleA(input, "single")).toBe(otherWithheld + (repeatsRow || repeatsField ? cityWithheld : 0));
    },
  });
});
