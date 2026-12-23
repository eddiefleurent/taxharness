import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapScheduleCFields } from "../../src/export/federal/f1040sc-fields.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { d, sumSafeCents } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function calc(extra: Partial<TaxReturnInputDraft>) {
  return calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(60_000), box2FedWithheldCents: d(2_000) }],
      ...extra,
    }),
  );
}

function lineCents(lines: readonly { line: string; amountCents: number }[], num: string): number {
  const row = lines.find((entry) => entry.line === num);
  if (!row) throw new Error(`missing line ${num}`);
  return row.amountCents;
}

describe("1099-G unemployment and withholding", () => {
  it("flows unemployment into federal AGI and withholding and subtracts it for CA", () => {
    runProperty({
      name: "1099G-CA",
      runs: 30,
      baseSeed: 0x1099_0001,
      generate: (rng) => ({ unemployment: d(rng.int(1_000, 20_000)), fedWh: d(rng.int(0, 2_000)), stateWh: d(rng.int(0, 1_500)) }),
      check: ({ unemployment, fedWh, stateWh }) => {
        const form = {
          form1099Gs: [
            {
              id: "g1",
              payerName: "State Workforce",
              owner: "primary" as const,
              box1UnemploymentCents: unemployment,
              box4FederalWithholdingCents: fedWh,
              box11StateWithholdingCents: stateWh,
              state: "CA",
            },
          ],
        };
        const base = calc({ state: "CA" });
        const withG = calc({ state: "CA", ...form });
        expect(withG.federal.unemploymentCompensationCents).toBe(unemployment);
        expect(sumSafeCents([withG.federal.agiCents, -base.federal.agiCents])).toBe(unemployment);
        expect(sumSafeCents([withG.federal.totalWithheldCents, -base.federal.totalWithheldCents])).toBe(fedWh);
        expect(sumSafeCents([withG.state.withholdingCents, -base.state.withholdingCents])).toBe(stateWh);
        expect(lineCents(withG.state.lines, "17")).toBe(lineCents(base.state.lines, "17"));
        expect(sumSafeCents([lineCents(withG.state.lines, "14"), -lineCents(base.state.lines, "14")])).toBe(unemployment);
        expect(withG.invariants).toEqual([]);
      },
    });
  });

  it("subtracts unemployment for VA without double subtracting an entered Schedule ADJ subtraction", () => {
    runProperty({
      name: "1099G-VA",
      runs: 30,
      baseSeed: 0x1099_0002,
      generate: (rng) => ({ unemployment: d(rng.int(1_000, 15_000)), stateWh: d(rng.int(0, 1_000)) }),
      check: ({ unemployment, stateWh }) => {
        const form = { form1099Gs: [{ id: "g1", box1UnemploymentCents: unemployment, box11StateWithholdingCents: stateWh, state: "VA" }] };
        const base = calc({ state: "VA", primaryAge: 40 });
        const withG = calc({ state: "VA", primaryAge: 40, ...form });
        expect(sumSafeCents([lineCents(withG.state.lines, "7"), -lineCents(base.state.lines, "7")])).toBe(unemployment);
        expect(lineCents(withG.state.lines, "9")).toBe(lineCents(base.state.lines, "9"));
        expect(sumSafeCents([withG.state.withholdingCents, -base.state.withholdingCents])).toBe(stateWh);
        const unrelated = d(2_000);
        const alreadyEntered = calc({ state: "VA", primaryAge: 40, ...form, vaScheduleAdj: { subtractionsCents: unrelated } });
        expect(lineCents(alreadyEntered.state.lines, "7")).toBe(sumSafeCents([unemployment, unrelated]));
        expect(alreadyEntered.invariants).toEqual([]);
      },
    });
  });

  it("excludes spouse 1099-G on Single and MFS", () => {
    const form = {
      form1099Gs: [
        {
          id: "g-spouse",
          owner: "spouse" as const,
          box1UnemploymentCents: d(8_000),
          box4FederalWithholdingCents: d(900),
          box11StateWithholdingCents: d(300),
          state: "CA",
        },
      ],
    };
    for (const filingStatus of ["single", "mfs"] as const) {
      const base = calc({ filingStatus, state: "CA" });
      const withSpouse = calc({ filingStatus, state: "CA", ...form });
      expect(withSpouse.federal.agiCents).toBe(base.federal.agiCents);
      expect(withSpouse.federal.totalWithheldCents).toBe(base.federal.totalWithheldCents);
      expect(withSpouse.state.withholdingCents).toBe(base.state.withholdingCents);
      expect(withSpouse.federal.unemploymentCompensationCents).toBeUndefined();
    }
  });
});

describe("1099-K business receipts", () => {
  it("flows owner-specific 1099-K into Schedule C and SE tax with federal and state withholding", () => {
    runProperty({
      name: "1099K-owner",
      runs: 30,
      baseSeed: 0x1099_0003,
      generate: (rng) => ({
        gross: d(rng.int(5_000, 40_000)),
        fedWh: d(rng.int(0, 1_500)),
        stateWh: d(rng.int(0, 1_000)),
        owner: rng.pick(["primary", "spouse"] as const),
      }),
      check: ({ gross, fedWh, stateWh, owner }) => {
        const extra: Partial<TaxReturnInputDraft> = {
          filingStatus: "mfj",
          state: "CA",
          form1099Ks: [
            {
              id: "k1",
              owner,
              box1aGrossAmountCents: gross,
              box4FederalWithholdingCents: fedWh,
              box8StateWithholdingCents: stateWh,
              state: "CA",
            },
          ],
        };
        const base = calc({ filingStatus: "mfj", state: "CA" });
        const withK = calc(extra);
        expect(sumSafeCents([withK.federal.scheduleCNetProfitCents, -base.federal.scheduleCNetProfitCents])).toBe(gross);
        expect(withK.federal.seTaxCents).toBeGreaterThan(base.federal.seTaxCents);
        expect(sumSafeCents([withK.federal.totalWithheldCents, -base.federal.totalWithheldCents])).toBe(fedWh);
        expect(sumSafeCents([withK.state.withholdingCents, -base.state.withholdingCents])).toBe(stateWh);
        expect(withK.invariants).toEqual([]);
      },
    });
  });

  it("excludes personal 1099-K from SE but keeps its withholding, and excludes spouse 1099-K on Single", () => {
    const personal = calc({
      form1099Ks: [
        {
          id: "k-personal",
          box1aGrossAmountCents: d(12_000),
          box4FederalWithholdingCents: d(700),
          isPersonalOrNonBusiness: true,
          state: "CA",
          box8StateWithholdingCents: d(200),
        },
      ],
      state: "CA",
    });
    const base = calc({ state: "CA" });
    expect(personal.federal.scheduleCNetProfitCents).toBe(base.federal.scheduleCNetProfitCents);
    expect(personal.federal.seTaxCents).toBe(base.federal.seTaxCents);
    expect(sumSafeCents([personal.federal.totalWithheldCents, -base.federal.totalWithheldCents])).toBe(d(700));
    const spouseOnSingle = calc({
      form1099Ks: [
        {
          id: "k-spouse",
          owner: "spouse",
          box1aGrossAmountCents: d(12_000),
          box4FederalWithholdingCents: d(700),
          box8StateWithholdingCents: d(200),
          state: "CA",
        },
      ],
      state: "CA",
    });
    expect(spouseOnSingle.federal.scheduleCNetProfitCents).toBe(base.federal.scheduleCNetProfitCents);
    expect(spouseOnSingle.federal.totalWithheldCents).toBe(base.federal.totalWithheldCents);
    expect(spouseOnSingle.state.withholdingCents).toBe(base.state.withholdingCents);
  });
});

describe("W-2G gambling winnings", () => {
  it("flows combined gambling winnings into AGI and withholding", () => {
    runProperty({
      name: "W2G-combined",
      runs: 30,
      baseSeed: 0x1099_0004,
      generate: (rng) => ({
        entered: d(rng.int(0, 5_000)),
        winnings: d(rng.int(1_000, 20_000)),
        fedWh: d(rng.int(0, 2_000)),
        stateWh: d(rng.int(0, 1_000)),
      }),
      check: ({ entered, winnings, fedWh, stateWh }) => {
        const base = calc({ state: "CA", gamblingWinningsCents: entered });
        const withG = calc({
          state: "CA",
          gamblingWinningsCents: entered,
          formW2Gs: [
            {
              id: "wg1",
              box1GrossWinningsCents: winnings,
              box4FederalWithholdingCents: fedWh,
              box15StateWithholdingCents: stateWh,
              state: "CA",
            },
          ],
        });
        expect(withG.federal.gamblingWinningsCents).toBe(sumSafeCents([entered, winnings]));
        expect(sumSafeCents([withG.federal.agiCents, -base.federal.agiCents])).toBe(winnings);
        expect(sumSafeCents([withG.federal.totalWithheldCents, -base.federal.totalWithheldCents])).toBe(fedWh);
        expect(sumSafeCents([withG.state.withholdingCents, -base.state.withholdingCents])).toBe(stateWh);
        expect(withG.invariants).toEqual([]);
      },
    });
  });

  it("keeps gambling winnings fully taxable for GA retirement exclusion", () => {
    const winnings = d(20_000);
    const base = calc({ state: "GA", primaryAge: 70 });
    const withG = calc({
      state: "GA",
      primaryAge: 70,
      formW2Gs: [{ id: "wg1", box1GrossWinningsCents: winnings, box15StateWithholdingCents: d(500), state: "GA" }],
    });
    expect(sumSafeCents([withG.federal.agiCents, -base.federal.agiCents])).toBe(winnings);
    expect(sumSafeCents([withG.state.taxableIncomeCents, -base.state.taxableIncomeCents])).toBe(winnings);
    expect(sumSafeCents([withG.state.withholdingCents, -base.state.withholdingCents])).toBe(d(500));
  });
});

describe("1098-E student loan interest", () => {
  it("adds 1098-E interest to the student loan deduction subject to cap and phaseout", () => {
    runProperty({
      name: "1098E-cap-phaseout",
      runs: 30,
      baseSeed: 0x1099_0005,
      generate: (rng) => ({ wages: d(rng.int(30_000, 55_000)), interest: d(rng.int(500, 5_000)), entered: d(rng.int(0, 800)) }),
      check: ({ wages, interest, entered }) => {
        const wagesDraft = {
          w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        };
        const withE = calc({
          ...wagesDraft,
          studentLoanInterest: { interestPaidCents: entered, form1098EReceived: entered > 0 },
          form1098Es: [{ id: "e1", box1StudentLoanInterestCents: interest }],
        });
        const expected = Math.min(sumSafeCents([entered, interest]), d(2_500));
        expect(withE.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(expected);
        const onlyE = calc({ ...wagesDraft, form1098Es: [{ id: "e1", box1StudentLoanInterestCents: interest }] });
        expect(onlyE.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(Math.min(interest, d(2_500)));
        expect(
          calc({ ...wagesDraft, form1098Es: [{ id: "e1", owner: "spouse", box1StudentLoanInterestCents: interest }] }).federal.agiCents,
        ).toBe(calc(wagesDraft).federal.agiCents);
      },
    });
    const highIncome = calc({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(250_000), box2FedWithheldCents: 0 }],
      form1098Es: [{ id: "e1", box1StudentLoanInterestCents: d(1_000) }],
    });
    expect(highIncome.federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0).toBe(0);
  });
});

describe("1099-INT and 1099-DIV state withholding", () => {
  it("flows Box 17 and Box 16 state withholding for CA IL NY VA and excludes spouse forms on Single", () => {
    for (const state of ["CA", "IL", "NY", "VA"] as const) {
      const base = calc({ state });
      const withWh = calc({
        state,
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(1_000), box17StateWithholdingCents: d(600), state }],
        form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: d(2_000), box16StateWithholdingCents: d(400), state }],
      });
      expect(sumSafeCents([withWh.state.withholdingCents, -base.state.withholdingCents])).toBe(d(1_000));
      const spouseForms = calc({
        state,
        form1099Ints: [
          { id: "i-s", payer: "Bank", owner: "spouse", box1InterestCents: d(1_000), box17StateWithholdingCents: d(600), state },
        ],
        form1099Divs: [
          { id: "d-s", payer: "Broker", owner: "spouse", box1aOrdinaryDividendsCents: d(2_000), box16StateWithholdingCents: d(400), state },
        ],
      });
      expect(spouseForms.state.withholdingCents).toBe(base.state.withholdingCents);
      expect(withWh.invariants).toEqual([]);
    }
  });
});

describe("W-2 Box 14 NY pretax", () => {
  it("increases NY additions without changing federal AGI and excludes spouse W-2 Box 14 on Single", () => {
    runProperty({
      name: "NY-box14",
      runs: 30,
      baseSeed: 0x1099_0006,
      generate: (rng) => ({ pretax: d(rng.int(500, 8_000)) }),
      check: ({ pretax }) => {
        const draft = {
          w2s: [
            {
              id: "w1",
              owner: "primary" as const,
              employer: "Acme",
              box1WagesCents: d(60_000),
              box2FedWithheldCents: d(2_000),
              state: "NY",
              box14NyPretaxCents: pretax,
            },
          ],
        };
        const base = calc({ state: "NY" });
        const withBox14 = calc({ state: "NY", ...draft });
        expect(withBox14.federal.agiCents).toBe(base.federal.agiCents);
        expect(sumSafeCents([lineCents(withBox14.state.lines, "24"), -lineCents(base.state.lines, "24")])).toBe(pretax);
        const spouseBox14 = calc({
          state: "NY",
          w2s: [
            { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(60_000), box2FedWithheldCents: d(2_000), state: "NY" },
            {
              id: "w-spouse",
              owner: "spouse",
              employer: "SpouseCo",
              box1WagesCents: d(10_000),
              box2FedWithheldCents: 0,
              state: "NY",
              box14NyPretaxCents: pretax,
            },
          ],
        });
        expect(lineCents(spouseBox14.state.lines, "24")).toBe(lineCents(base.state.lines, "24"));
        expect(withBox14.invariants).toEqual([]);
      },
    });
  });
});

describe("export and reconciliation with all new forms", () => {
  it("keeps Form 1040 and Schedule 1 PDF fields and runtime reconciliation in sync", () => {
    const extra: Partial<TaxReturnInputDraft> = {
      state: "CA",
      form1099Gs: [
        { id: "g1", box1UnemploymentCents: d(4_000), box4FederalWithholdingCents: d(300), box11StateWithholdingCents: d(100), state: "CA" },
      ],
      form1099Ks: [
        { id: "k1", box1aGrossAmountCents: d(9_000), box4FederalWithholdingCents: d(200), box8StateWithholdingCents: d(150), state: "CA" },
      ],
      formW2Gs: [
        {
          id: "wg1",
          box1GrossWinningsCents: d(3_000),
          box4FederalWithholdingCents: d(250),
          box15StateWithholdingCents: d(120),
          state: "CA",
        },
      ],
      form1098Es: [{ id: "e1", box1StudentLoanInterestCents: d(1_000) }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(1_000), box17StateWithholdingCents: d(600), state: "CA" }],
      form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: d(2_000), box16StateWithholdingCents: d(400), state: "CA" }],
    };
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(60_000), box2FedWithheldCents: d(2_000) }],
      ...extra,
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const fields1040 = mapForm1040Fields(input, result);
    expect(fields1040.text[FORM_1040_FIELDS.line25bForm1099Withholding]).toContain("750");
    expect(fields1040.text[FORM_1040_FIELDS.line25dTotalWithholding]).toContain("2,750");
    const schedule1 = mapSchedule1Fields(input, result);
    expect(schedule1.text[SCHEDULE_1_FIELDS.line7Unemployment]).toContain("4,000");
    expect(schedule1.text[SCHEDULE_1_FIELDS.line8bGambling]).toContain("3,000");
    expect(schedule1.text[SCHEDULE_1_FIELDS.line21StudentLoanInterest]).toContain("1,000");
    const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040s1: schedule1, f1040sc: [mapScheduleCFields(input, result)] }, issues);
    expect(issues).toEqual([]);
  });
});

describe("VA unemployment subtraction, 1098-E overlap, and 1099-K warning properties", () => {
  it("subtracts full VA unemployment plus unrelated Schedule ADJ subtractions on line 7", () => {
    const result = calc({
      state: "VA",
      primaryAge: 40,
      form1099Gs: [{ id: "g1", box1UnemploymentCents: d(5_000), state: "VA" }],
      vaScheduleAdj: { subtractionsCents: d(2_000) },
    });
    expect(lineCents(result.state.lines, "7")).toBe(d(7_000));
    expect(result.invariants).toEqual([]);
  });

  it("warns on manual plus 1098-E student loan interest overlap", () => {
    const result = calc({
      studentLoanInterest: { interestPaidCents: d(900), form1098EReceived: true },
      form1098Es: [{ id: "e1", box1StudentLoanInterestCents: d(1_100) }],
    });
    expect(result.warnings.some((w) => w.code === "STUDENT_LOAN_INTEREST_OVERLAP_REVIEW")).toBe(true);
    expect(result.invariants).toEqual([]);
  });

  it("warns that business 1099-K receipts are added to Schedule C unless personal", () => {
    const business = calc({ form1099Ks: [{ id: "k1", box1aGrossAmountCents: d(9_000) }], scheduleCNetProfitCents: d(2_000) });
    expect(business.warnings.some((w) => w.code === "FORM_1099K_CLASSIFICATION_REVIEW")).toBe(true);
    expect(business.warnings.find((w) => w.code === "FORM_1099K_CLASSIFICATION_REVIEW")?.message).toContain(
      "not already included in Schedule C",
    );
    expect(business.invariants).toEqual([]);
    const personal = calc({ form1099Ks: [{ id: "k1", box1aGrossAmountCents: d(9_000), isPersonalOrNonBusiness: true }] });
    expect(personal.warnings.some((w) => w.code === "FORM_1099K_CLASSIFICATION_REVIEW")).toBe(false);
    expect(personal.invariants).toEqual([]);
  });

  it("preserves 1099-G state refund with review warning and excludes it from AGI", () => {
    const base = calc({});
    const result = calc({ form1099Gs: [{ id: "g1", box2StateLocalRefundCents: d(1_500), box3RefundYear: 2024 }] });
    expect(result.federal.agiCents).toBe(base.federal.agiCents);
    expect(result.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(true);
    expect(result.invariants).toEqual([]);
  });

  it("warns when INT DIV G K or W-2G state withholding has no state, respecting nonjoint spouse filtering", () => {
    runProperty({
      name: "missing-state-withholding-warnings",
      runs: 12,
      baseSeed: 0x1099_0007,
      generate: (rng) => ({ cents: d(rng.int(1, 2_000)) }),
      check: ({ cents }) => {
        const missing = calc({
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(1_000), box17StateWithholdingCents: cents }],
          form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: d(1_000), box16StateWithholdingCents: cents }],
          form1099Gs: [{ id: "g1", box11StateWithholdingCents: cents }],
          form1099Ks: [{ id: "k1", box1aGrossAmountCents: d(1_000), box8StateWithholdingCents: cents, isPersonalOrNonBusiness: true }],
          formW2Gs: [{ id: "wg1", box1GrossWinningsCents: d(1_000), box15StateWithholdingCents: cents }],
        });
        const missingWarnings = missing.warnings.filter((w) => w.code === "FORM_1099_STATE_MISSING");
        expect(missingWarnings).toHaveLength(5);
        expect(missingWarnings.map((w) => w.message)).toEqual([
          expect.stringContaining("Form 1099-INT"),
          expect.stringContaining("Form 1099-DIV"),
          expect.stringContaining("Form 1099-G"),
          expect.stringContaining("Form 1099-K"),
          expect.stringContaining("Form W-2G"),
        ]);
        expect(missing.invariants).toEqual([]);
        const withState = calc({ form1099Gs: [{ id: "g1", box11StateWithholdingCents: cents, state: "CA" }], state: "CA" });
        expect(withState.warnings.some((w) => w.code === "FORM_1099_STATE_MISSING")).toBe(false);
        const spouseOnSingle = calc({
          filingStatus: "single",
          form1099Gs: [{ id: "g-s", owner: "spouse", box11StateWithholdingCents: cents }],
          form1099Ints: [{ id: "i-s", payer: "Bank", owner: "spouse", box1InterestCents: d(1_000), box17StateWithholdingCents: cents }],
        });
        expect(spouseOnSingle.warnings.some((w) => w.code === "FORM_1099_STATE_MISSING")).toBe(false);
        const spouseOnMfj = calc({ filingStatus: "mfj", form1099Gs: [{ id: "g-s", owner: "spouse", box11StateWithholdingCents: cents }] });
        expect(spouseOnMfj.warnings.some((w) => w.code === "FORM_1099_STATE_MISSING")).toBe(true);
      },
    });
    const generic125 = calc({
      state: "NY",
      w2s: [
        {
          id: "w-ny",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: d(60_000),
          box2FedWithheldCents: d(2_000),
          state: "NY",
          box14Items: [{ code: "IRC125", amountCents: d(3_000) }],
        },
      ],
    });
    expect(generic125.warnings.some((w) => w.code === "NY_BOX14_GENERIC_125_REVIEW")).toBe(true);
    expect(generic125.warnings.find((w) => w.code === "NY_BOX14_GENERIC_125_REVIEW")?.message).toContain(
      "Confirm NYC flexible benefits program participation",
    );
    expect(generic125.invariants).toEqual([]);
  });

  it("traces INT DIV G K and W-2G state withholding in provenance", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(60_000), box2FedWithheldCents: d(2_000) }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(1_000), box17StateWithholdingCents: d(100), state: "CA" }],
      form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: d(2_000), box16StateWithholdingCents: d(200), state: "CA" }],
      form1099Gs: [{ id: "g1", box11StateWithholdingCents: d(300), state: "CA" }],
      form1099Ks: [
        { id: "k1", box1aGrossAmountCents: d(1_000), box8StateWithholdingCents: d(400), state: "CA", isPersonalOrNonBusiness: true },
      ],
      formW2Gs: [{ id: "wg1", box1GrossWinningsCents: d(1_000), box15StateWithholdingCents: d(500), state: "CA" }],
    });
    const result = calculateReturn(input);
    const prov = buildReturnProvenance(input, result);
    const withholding = prov.states.CA?.find((l) => l.line === "withholding");
    const givens = withholding?.given ?? [];
    expect(givens.map((g) => g.amountCents)).toEqual(expect.arrayContaining([d(100), d(200), d(300), d(400), d(500)]));
    expect(withholding?.amountCents).toBe(result.state.withholdingCents);
  });
});
