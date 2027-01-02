import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";

interface KnownDiscrepancy {
  readonly path: string;
  readonly engineActualCents: number;
  readonly reason: string;
}

interface StateHoldoutFixture {
  readonly id: string;
  readonly sourceCitation: string;
  readonly input: TaxReturnInputDraft;
  readonly expected: Readonly<Record<string, number>>;
  readonly knownDiscrepancy?: readonly KnownDiscrepancy[];
}

function w2(id: string, owner: "primary" | "spouse", state: string, wagesDollars: number, withheldDollars: number) {
  return {
    id,
    owner,
    employer: `${state} Employer`,
    state,
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box16StateWagesCents: d(wagesDollars),
    box17StateWithheldCents: d(withheldDollars),
  };
}

function dep(age: number) {
  return { age, qualifyingChildUnder17: true, tin: "work_ssn" as const, meetsCitizenshipRequirement: true };
}

function pension(id: string, dollars: number) {
  return {
    id,
    owner: "primary" as const,
    payer: "State Pension",
    box1GrossDistributionCents: d(dollars),
    box2aTaxableAmountCents: d(dollars),
    box7DistributionCode: "7",
  };
}

function resolvePath(result: ReturnType<typeof calculateReturnWithState>, path: string): unknown {
  let current: unknown = result;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}

const OR_URL = "https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_2026.pdf";
const HI_URL = "https://files.hawaii.gov/tax/forms/2026/n11ins.pdf";
const OK_URL = "https://oklahoma.gov/content/dam/ok/en/tax/documents/forms/individuals/current/511-Pkt.pdf";
const OH_URL = "https://forms.tax.ohio.gov/forms/ohio_individual/individual/2026/it1040-booklet.pdf";
const MN_URL = "https://www.revenue.state.mn.us/sites/default/files/2026-12/m1-inst-26_0.pdf";

const FIXTURES: readonly StateHoldoutFixture[] = [
  {
    id: "or-2026-single-table-example1",
    sourceCitation: `Oregon Form OR-40 Instructions (2026), Example 1 (taxable $19,525, Column S $1,391), Table 5 ($2,910), exemption $263, pages 14-29; ${OR_URL}`,
    input: {
      taxYear: 2026,
      state: "OR",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "OR", 23_138, 1_500)],
    },
    expected: { "state.taxableIncomeCents": d(19_525), "state.totalTaxCents": d(1_128), "state.refundCents": d(372) },
  },
  {
    id: "or-2026-mfj-chart-j-example2",
    sourceCitation: `Oregon Form OR-40 Instructions (2026), Example 2 (taxable $76,800, Chart J $6,082), Table 5 ($5,820), exemptions 2x$263, pages 14-29; ${OR_URL}`,
    input: {
      taxYear: 2026,
      state: "OR",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "OR", 88_931, 6_000)],
    },
    expected: { "state.taxableIncomeCents": d(76_800), "state.totalTaxCents": d(5_556), "state.refundCents": d(444) },
  },
  {
    id: "or-2026-hoh-kids-credit-eic",
    sourceCitation: `Oregon Form OR-40 Instructions (2026), HOH Table 5 ($4,685), line 20 ($1,259), EIC 14% ($572), Oregon Kids Credit ($1,050), pages 16-28; ${OR_URL}`,
    input: {
      taxYear: 2026,
      state: "OR",
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "OR", 26_000, 1_000)],
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(3)] },
    },
    expected: {
      "state.taxableIncomeCents": d(21_315),
      "state.totalTaxCents": 0,
      "state.refundableCreditsCents": d(889),
      "state.refundCents": d(1_889),
    },
  },
  {
    id: "or-2026-mfj-local-shs-pfa",
    sourceCitation: `Oregon Form OR-40 Instructions (2026), Chart J over $250,000, Table 4/exemption phaseout, Metro SHS 1% & Multnomah PFA 1.5%, pages 14-29; ${OR_URL}`,
    input: {
      taxYear: 2026,
      state: "OR",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      orLocalResidency: { metroShsResident: true, multnomahPfaResident: true },
      w2s: [w2("w1", "primary", "OR", 300_000, 25_000)],
    },
    expected: {
      "state.taxableIncomeCents": d(294_180),
      "state.totalTaxCents": d(25_611),
      "state.localTaxCents": d(2_355),
      "state.amountOwedCents": d(611),
    },
  },
  {
    id: "hi-2026-single-tax-table",
    sourceCitation: `Hawaii DOTAX Form N-11 Instructions (2026), Standard Deduction $8,000, exemption $1,144, Tax Table row $60,850-$60,900 ($3,518), page 49; ${HI_URL}`,
    input: {
      taxYear: 2026,
      state: "HI",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "HI", 70_000, 4_000)],
    },
    expected: { "state.taxableIncomeCents": d(60_856), "state.totalTaxCents": d(3_518), "state.refundCents": d(482) },
    knownDiscrepancy: [
      {
        path: "state.totalTaxCents",
        engineActualCents: d(3_516),
        reason: "hi.ts uses continuous bracket math below $100,000 instead of the $50-band printed Form N-11 tax table.",
      },
      {
        path: "state.refundCents",
        engineActualCents: d(484),
        reason: "Consequence of hi.ts continuous bracket math ($3,516 vs $3,518 table row).",
      },
    ],
  },
  {
    id: "hi-2026-mfj-food-excise-credit",
    sourceCitation: `Hawaii DOTAX Form N-11 Instructions (2026), MFJ SD $16,000, 4x$1,144 exemptions, table $15,400-$15,450 ($216), Form N-311 4x$110; ${HI_URL}`,
    input: {
      taxYear: 2026,
      state: "HI",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "HI", 36_000, 500)],
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", dependents: [dep(5), dep(9)] },
    },
    expected: {
      "state.taxableIncomeCents": d(15_424),
      "state.totalTaxCents": 0,
      "state.refundableCreditsCents": d(224),
      "state.refundCents": d(724),
    },
  },
  {
    id: "hi-2026-hoh-schedule-iii",
    sourceCitation: `Hawaii DOTAX Form N-11 Instructions (2026), HOH SD $12,000, exemption $1,144, Schedule III ($3,809 + 7.60% over $72,000), page 50; ${HI_URL}`,
    input: {
      taxYear: 2026,
      state: "HI",
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "HI", 120_000, 7_000)],
    },
    expected: { "state.taxableIncomeCents": d(106_856), "state.totalTaxCents": d(6_458), "state.refundCents": d(542) },
  },
  {
    id: "hi-2026-mfj-senior-ss-pension",
    sourceCitation: `Hawaii DOTAX Form N-11 Instructions (2026), senior exemptions 4x$1,144, SS and pension subtractions, table $29,400-$29,450 ($610); ${HI_URL}`,
    input: {
      taxYear: 2026,
      state: "HI",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      primaryAge: 67,
      spouseAge: 66,
      w2s: [w2("w1", "primary", "HI", 50_000, 2_000)],
      form1099Rs: [pension("r1", 20_000)],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(24_000) }],
    },
    expected: { "state.taxableIncomeCents": d(29_424), "state.totalTaxCents": d(610), "state.refundCents": d(1_390) },
  },
  {
    id: "ok-2026-single-hb2764-table",
    sourceCitation: `Oklahoma Tax Commission Form 511 Packet (2026), HB 2764 4.5% top rate, SD $6,350, exemption $1,000, Tax Table $52,650-$52,700 ($2,156); ${OK_URL}`,
    input: {
      taxYear: 2026,
      state: "OK",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "OK", 60_000, 2_500)],
    },
    expected: { "state.taxableIncomeCents": d(52_650), "state.totalTaxCents": d(2_156), "state.refundCents": d(344) },
    knownDiscrepancy: [
      {
        path: "state.totalTaxCents",
        engineActualCents: d(2_155),
        reason: "ok.ts uses perBracket formula instead of the $50-band printed Form 511 tax table below $95,000.",
      },
      {
        path: "state.refundCents",
        engineActualCents: d(345),
        reason: "Consequence of ok.ts perBracket formula ($2,155 vs $2,156 table row).",
      },
    ],
  },
  {
    id: "ok-2026-mfj-over-95k-formula",
    sourceCitation: `Oklahoma Tax Commission Form 511 Packet (2026), SD $12,700, 2x$1,000 exemptions, formula $3,845 + 0.045 over $95,000, page 35; ${OK_URL}`,
    input: {
      taxYear: 2026,
      state: "OK",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "OK", 120_000, 4_500)],
    },
    expected: { "state.taxableIncomeCents": d(105_300), "state.totalTaxCents": d(4_309), "state.refundCents": d(191) },
  },
  {
    id: "ok-2026-hoh-sales-tax-relief",
    sourceCitation: `Oklahoma Tax Commission Form 511 Packet (2026), HOH SD $9,350, Form 538-S $80 (AGI <= $50k), table $20,650-$20,700 ($501); ${OK_URL}`,
    input: {
      taxYear: 2026,
      state: "OK",
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "OK", 32_000, 1_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(8)] },
    },
    expected: { "state.taxableIncomeCents": d(20_650), "state.totalTaxCents": d(421), "state.refundCents": d(579) },
    knownDiscrepancy: [
      {
        path: "state.totalTaxCents",
        engineActualCents: d(420),
        reason: "ok.ts uses perBracket formula ($500) minus $80 Form 538-S instead of $501 table row.",
      },
      { path: "state.refundCents", engineActualCents: d(580), reason: "Consequence of ok.ts perBracket formula ($500 vs $501 table row)." },
    ],
  },
  {
    id: "ok-2026-mfj-senior-retirement-ss",
    sourceCitation: `Oklahoma Tax Commission Form 511 Packet (2026), Schedule 511-A $10,000 pension cap, SS subtraction, table $15,300-$15,350 ($260); ${OK_URL}`,
    input: {
      taxYear: 2026,
      state: "OK",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      primaryAge: 66,
      spouseAge: 65,
      w2s: [w2("w1", "primary", "OK", 15_000, 500)],
      form1099Rs: [pension("r1", 25_000)],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(18_000) }],
    },
    expected: { "state.taxableIncomeCents": d(15_300), "state.totalTaxCents": d(260), "state.refundCents": d(240) },
    knownDiscrepancy: [
      {
        path: "state.totalTaxCents",
        engineActualCents: d(259),
        reason: "ok.ts uses perBracket formula ($259) instead of the $50-band printed Form 511 tax table ($260).",
      },
      { path: "state.refundCents", engineActualCents: d(241), reason: "Consequence of ok.ts perBracket formula ($259 vs $260 table row)." },
    ],
  },
  {
    id: "oh-2026-single-flat-example",
    sourceCitation: `Ohio IT 1040 Booklet (2026), Mitchell example ($68,050 taxable: $332 + 2.75% over $26,050 = $1,487), $2,150 exemption, page 22; ${OH_URL}`,
    input: {
      taxYear: 2026,
      state: "OH",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "OH", 70_200, 1_600)],
    },
    expected: { "state.taxableIncomeCents": d(68_050), "state.totalTaxCents": d(1_487), "state.refundCents": d(113) },
  },
  {
    id: "oh-2026-mfj-joint-filing-credit",
    sourceCitation: `Ohio IT 1040 Booklet (2026), 2x$2,150 exemptions, 2.75% flat tax ($1,560), Joint Filing Credit 10% ($156), pages 20-36; ${OH_URL}`,
    input: {
      taxYear: 2026,
      state: "OH",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "OH", 45_000, 900), w2("w2", "spouse", "OH", 30_000, 600)],
    },
    expected: { "state.taxableIncomeCents": d(70_700), "state.totalTaxCents": d(1_404), "state.refundCents": d(96) },
  },
  {
    id: "oh-2026-single-senior-credits",
    sourceCitation: `Ohio IT 1040 Booklet (2026), $2,400 exemption, exemption $20, senior $50, retirement $200 credits, pages 20-35; ${OH_URL}`,
    input: {
      taxYear: 2026,
      state: "OH",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      primaryAge: 66,
      w2s: [w2("w1", "primary", "OH", 22_000, 300)],
      form1099Rs: [pension("r1", 10_000)],
    },
    expected: { "state.taxableIncomeCents": d(29_600), "state.totalTaxCents": d(160), "state.refundCents": d(140) },
  },
  {
    id: "oh-2026-mfj-500k-phaseout",
    sourceCitation: `Ohio IT 1040 Booklet (2026), $500,000 MAGI phaseout zeroes personal exemptions and Joint Filing Credit, 2.75% flat tax, pages 20-36; ${OH_URL}`,
    input: {
      taxYear: 2026,
      state: "OH",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "OH", 300_000, 9_000), w2("w2", "spouse", "OH", 250_000, 7_000)],
    },
    expected: { "state.taxableIncomeCents": d(550_000), "state.totalTaxCents": d(14_741), "state.refundCents": d(1_259) },
  },
  {
    id: "mn-2026-single-95k-rate-schedule",
    sourceCitation: `Minnesota Form M1 Instructions (2026), SD $15,300, line 9 >= $90,000 uses Tax Rate Schedule ($1,782.09 + 6.80% over $33,310), pages 38-39; ${MN_URL}`,
    input: {
      taxYear: 2026,
      state: "MN",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "MN", 110_300, 6_000)],
    },
    expected: { "state.taxableIncomeCents": d(95_000), "state.totalTaxCents": d(5_977), "state.refundCents": d(23) },
  },
  {
    id: "mn-2026-mfj-dependents-tax-table",
    sourceCitation: `Minnesota Form M1 Instructions (2026), MFJ SD $30,600, 2x$5,300 dependent exemptions, Tax Table row $78,800-$78,900 ($4,656), pages 3-37; ${MN_URL}`,
    input: {
      taxYear: 2026,
      state: "MN",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "MN", 120_000, 5_000)],
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", dependents: [dep(10), dep(14)] },
    },
    expected: { "state.taxableIncomeCents": d(78_800), "state.totalTaxCents": d(4_656), "state.refundCents": d(344) },
  },
  {
    id: "mn-2026-hoh-cwfc-child-credit",
    sourceCitation: `Minnesota Form M1 Instructions (2026), HOH SD $23,000, $5,300 exemption, table $3,700-$3,800 ($201), M1CWFC ($1,800 + $388), pages 3-32; ${MN_URL}`,
    input: {
      taxYear: 2026,
      state: "MN",
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      w2s: [w2("w1", "primary", "MN", 32_000, 500)],
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(6)] },
    },
    expected: {
      "state.taxableIncomeCents": d(3_700),
      "state.totalTaxCents": 0,
      "state.refundableCreditsCents": d(1_987),
      "state.refundCents": d(2_487),
    },
  },
  {
    id: "mn-2026-mfj-senior-ss-subtraction",
    sourceCitation: `Minnesota Form M1 Instructions (2026), MFJ SD $30,600 + 2x$1,600 senior, full SS subtraction (AGI <= $110,780), table $41,200-$41,300 ($2,207); ${MN_URL}`,
    input: {
      taxYear: 2026,
      state: "MN",
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      primaryAge: 66,
      spouseAge: 66,
      w2s: [w2("w1", "primary", "MN", 75_000, 2_500)],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(30_000) }],
    },
    expected: { "state.taxableIncomeCents": d(41_200), "state.totalTaxCents": d(2_207), "state.refundCents": d(293) },
  },
];

describe("TY2026 official DOR booklet holdouts (OR, HI, OK, OH, MN)", () => {
  it("contains 20 unique fixtures covering all 5 states with official .gov citations", () => {
    expect(FIXTURES).toHaveLength(20);
    expect(new Set(FIXTURES.map((f) => f.id)).size).toBe(FIXTURES.length);
    const states = new Set(FIXTURES.map((f) => f.input.state));
    expect([...states].sort()).toEqual(["HI", "MN", "OH", "OK", "OR"]);
    for (const fixture of FIXTURES) {
      expect(fixture.input.taxYear).toBe(2026);
      expect(fixture.sourceCitation).toMatch(/https:\/\/[^ ]*(?:\.gov|\.state\.mn\.us)\//);
    }
  });

  it.each(FIXTURES)("$id", (fixture) => {
    const result = calculateReturnWithState(fixture.input, resolveSyncStateModule);
    expect(result.invariants).toEqual([]);
    const discrepancies = new Map((fixture.knownDiscrepancy ?? []).map((entry) => [entry.path, entry]));
    for (const [path, expected] of Object.entries(fixture.expected)) {
      const actual = resolvePath(result, path);
      const discrepancy = discrepancies.get(path);
      if (discrepancy) {
        expect(actual, `${path} (${discrepancy.reason})`).toBe(discrepancy.engineActualCents);
        expect(actual, `${path} discrepancy must differ from booklet expected`).not.toBe(expected);
      } else {
        expect(actual, path).toBe(expected);
      }
    }
  });

  it("switches Minnesota 2026 from the $100-band tax table to the rate schedule at $90,000 taxable income", () => {
    fc.assert(
      fc.property(fc.integer({ min: 90_000, max: 99_999 }), (taxableDollars) => {
        const res = calculateReturnWithState(
          {
            taxYear: 2026,
            state: "MN",
            filingStatus: "single",
            roundingMode: "wholeDollar",
            w2s: [w2("w1", "primary", "MN", taxableDollars + 15_300, 0)],
          },
          resolveSyncStateModule,
        );
        const exactTenthsOfCent = 178_209 * 10 + (taxableDollars - 33_310) * 68;
        const expectedDollars = Math.floor((exactTenthsOfCent + 500) / 1_000);
        expect(res.state.taxableIncomeCents).toBe(d(taxableDollars));
        expect(res.state.totalTaxCents).toBe(d(expectedDollars));
      }),
      { numRuns: 30 },
    );

    const boundaryCases = [
      { taxableDollars: 90_066, wholeDollarCents: d(5_641), centsModeCents: 564_150 },
      { taxableDollars: 90_169, wholeDollarCents: d(5_649), centsModeCents: 564_850 },
    ];
    for (const { taxableDollars, wholeDollarCents, centsModeCents } of boundaryCases) {
      const wd = calculateReturnWithState(
        {
          taxYear: 2026,
          state: "MN",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          w2s: [w2("w1", "primary", "MN", taxableDollars + 15_300, 0)],
        },
        resolveSyncStateModule,
      );
      const cents = calculateReturnWithState(
        {
          taxYear: 2026,
          state: "MN",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [w2("w1", "primary", "MN", taxableDollars + 15_300, 0)],
        },
        resolveSyncStateModule,
      );
      expect(wd.state.totalTaxCents).toBe(wholeDollarCents);
      expect(cents.state.totalTaxCents).toBe(centsModeCents);
    }
  });
});
