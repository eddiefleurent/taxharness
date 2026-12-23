import { describe, expect, it } from "vitest";
import {
  Form1099DivExtract,
  Form1099IntExtract,
  Form1099RExtract,
  type NativePageExtraction,
  NativePageExtractionSchema,
  normalizePageToCents,
  W2Extract,
} from "../../src/ai/index.js";
import {
  dedupeExtractedRecords,
  form1099DivDedupKey,
  form1099IntDedupKey,
  form1099RDedupKey,
  type RecordDocIds,
  w2DedupKey,
} from "../../src/pipeline/dedupe.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import {
  type Form1099Div,
  Form1099DivSchema,
  type Form1099Int,
  Form1099IntSchema,
  type Form1099R,
  Form1099RSchema,
  TaxReturnInputSchema,
  type W2,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const IDENTITY_META_KEYS = ["recipientName", "accountLast4", "ownerHint", "copyLabel", "corrected", "voided"] as const;

function assertSchemaCoverage(
  schemaKeys: readonly string[],
  fixtureKeys: readonly string[],
  checkedKeys: readonly string[],
  allowlistedKeys: readonly string[],
): void {
  const sortedSchema = [...schemaKeys].sort();
  expect([...fixtureKeys].sort()).toEqual(sortedSchema);
  const overlap = checkedKeys.filter((k) => allowlistedKeys.includes(k));
  expect(overlap).toEqual([]);
  expect([...new Set([...checkedKeys, ...allowlistedKeys])].sort()).toEqual(sortedSchema);
}

function ingestNativePage(rawPage: NativePageExtraction) {
  const parsed = NativePageExtractionSchema.parse(rawPage);
  const { page, issues } = normalizePageToCents(parsed);
  expect(issues).toEqual([]);
  const failures: string[] = [];
  const batches = nativePageRecords(page, "parity-0-0", undefined, "single", failures);
  expect(failures).toEqual([]);
  const w2s: W2[] = [];
  const form1099Ints: Form1099Int[] = [];
  const form1099Divs: Form1099Div[] = [];
  const form1099Rs: Form1099R[] = [];
  for (const batch of batches) {
    if (batch.kind === "w2") w2s.push(...batch.records);
    else if (batch.kind === "1099_int") form1099Ints.push(...batch.records);
    else if (batch.kind === "1099_div") form1099Divs.push(...batch.records);
    else if (batch.kind === "1099_r") form1099Rs.push(...batch.records);
  }
  const deduped = dedupeExtractedRecords({ w2s, form1099Ints, form1099Divs, form1099Rs });
  expect(deduped.duplicatesDropped).toBe(0);
  return deduped;
}

describe("native PDF extraction round-trip schema parity", () => {
  it("preserves every non-allowlisted extracted field on W-2, 1099-DIV, 1099-INT, and 1099-R through normalize, map, and dedupe", () => {
    const w2Fixture = {
      payerOrEmployerName: "Hudson Valley Corp",
      recipientName: "Alex Rivera",
      accountLast4: "9001",
      ownerHint: "primary" as const,
      copyLabel: "Copy B",
      corrected: false,
      voided: false,
      employeeName: "Alex Rivera",
      box1Wages: "125,000.50",
      box2FedWithheld: "22,500.25",
      box3SsWages: "125,000.50",
      box4SsWithheld: "7,750.03",
      box7SocialSecurityTips: "350.00",
      box5MedicareWages: "128,500.50",
      box6MedicareWithheld: "1,863.26",
      box10DependentCare: "2,500.00",
      box12: [{ code: "D", amount: "10,000.00" }],
      box14Items: [{ code: "414H", amount: "1,200.00" }],
      box13: { statutoryEmployee: true, retirementPlan: true, thirdPartySickPay: false },
      states: [
        { box15State: "NY", box15EmployerStateIdLast4: "8899", box16StateWages: "125,000.50", box17StateWithheld: "6,400.00" },
        { box15State: "NJ", box15EmployerStateIdLast4: "7766", box16StateWages: "15,000.00", box17StateWithheld: "750.00" },
      ],
      locals: [{ box18LocalWages: "95,000.00", box19LocalWithheld: "950.00", box20LocalityName: "YON" }],
    };

    const divFixture = {
      payerOrEmployerName: "Fidelity Brokerage",
      recipientName: "Alex Rivera",
      accountLast4: "5544",
      ownerHint: "primary" as const,
      copyLabel: "Copy B",
      corrected: false,
      voided: false,
      isSummary: false,
      box1aOrdinaryDividends: "8,400.00",
      box1bQualifiedDividends: "6,100.00",
      box2aCapitalGainDistributions: "2,300.00",
      box2bUnrecap1250Gain: "450.25",
      box2dCollectiblesGain: "600.50",
      box3NondividendDistributions: "325.75",
      box4FedWithheld: "400.00",
      box5Section199aDividends: "510.00",
      box7ForeignTaxPaid: "145.50",
      box12ExemptInterestDividends: "280.00",
      box13SpecifiedPrivateActivityBondInterest: "95.00",
      usTreasuryDividend: "620.00",
      states: [{ state: "NY", stateIncome: "8,400.00", stateTaxWithheld: "210.00" }],
    };

    const intFixture = {
      payerOrEmployerName: "Vanguard Bank",
      recipientName: "Alex Rivera",
      accountLast4: "6677",
      ownerHint: "primary" as const,
      copyLabel: "Copy B",
      corrected: false,
      voided: false,
      isSummary: false,
      box1Interest: "3,200.40",
      box2EarlyWithdrawalPenalty: "75.00",
      box3UsTreasuryInterest: "1,100.00",
      box4FedWithheld: "320.00",
      box6ForeignTaxPaid: "85.25",
      box8TaxExemptInterest: "440.00",
      box9PrivateActivityBondInterest: "110.00",
      states: [{ state: "NY", stateIncome: "3,200.40", stateTaxWithheld: "160.00" }],
    };

    const rFixture = {
      payerOrEmployerName: "Schwab Retirement",
      recipientName: "Alex Rivera",
      accountLast4: "8899",
      ownerHint: "primary" as const,
      copyLabel: "Copy B",
      corrected: false,
      voided: false,
      box1GrossDistribution: "18,000.00",
      box2aTaxableAmount: "15,500.00",
      box2bTaxableNotDetermined: true,
      box2bTotalDistribution: true,
      box4FedWithheld: "1,800.00",
      box7DistributionCode: "7",
      box7IraSepSimple: true,
      states: [{ state: "NY", stateIncome: "15,500.00", stateTaxWithheld: "620.00" }],
    };

    assertSchemaCoverage(
      Object.keys(W2Extract.shape),
      Object.keys(w2Fixture),
      [
        "payerOrEmployerName",
        "box1Wages",
        "box2FedWithheld",
        "box3SsWages",
        "box4SsWithheld",
        "box7SocialSecurityTips",
        "box5MedicareWages",
        "box6MedicareWithheld",
        "box10DependentCare",
        "box12",
        "box14Items",
        "box13",
        "states",
        "locals",
      ],
      [...IDENTITY_META_KEYS, "employeeName"],
    );
    assertSchemaCoverage(
      Object.keys(W2Extract.shape.box13.unwrap().shape),
      Object.keys(w2Fixture.box13),
      ["statutoryEmployee", "retirementPlan", "thirdPartySickPay"],
      [],
    );
    assertSchemaCoverage(
      Object.keys(W2Extract.shape.states.unwrap().element.shape),
      Object.keys(w2Fixture.states[0]!),
      ["box15State", "box16StateWages", "box17StateWithheld"],
      ["box15EmployerStateIdLast4"],
    );
    assertSchemaCoverage(
      Object.keys(W2Extract.shape.locals.unwrap().element.shape),
      Object.keys(w2Fixture.locals[0]!),
      ["box18LocalWages", "box19LocalWithheld", "box20LocalityName"],
      [],
    );

    assertSchemaCoverage(
      Object.keys(Form1099DivExtract.shape),
      Object.keys(divFixture),
      [
        "payerOrEmployerName",
        "box1aOrdinaryDividends",
        "box1bQualifiedDividends",
        "box2aCapitalGainDistributions",
        "box2bUnrecap1250Gain",
        "box2dCollectiblesGain",
        "box3NondividendDistributions",
        "box4FedWithheld",
        "box5Section199aDividends",
        "box7ForeignTaxPaid",
        "box12ExemptInterestDividends",
        "box13SpecifiedPrivateActivityBondInterest",
        "usTreasuryDividend",
        "states",
      ],
      [...IDENTITY_META_KEYS, "isSummary"],
    );

    assertSchemaCoverage(
      Object.keys(Form1099IntExtract.shape),
      Object.keys(intFixture),
      [
        "payerOrEmployerName",
        "box1Interest",
        "box2EarlyWithdrawalPenalty",
        "box3UsTreasuryInterest",
        "box4FedWithheld",
        "box6ForeignTaxPaid",
        "box8TaxExemptInterest",
        "box9PrivateActivityBondInterest",
        "states",
      ],
      [...IDENTITY_META_KEYS, "isSummary"],
    );

    assertSchemaCoverage(
      Object.keys(Form1099RExtract.shape),
      Object.keys(rFixture),
      [
        "payerOrEmployerName",
        "box1GrossDistribution",
        "box2aTaxableAmount",
        "box2bTaxableNotDetermined",
        "box2bTotalDistribution",
        "box4FedWithheld",
        "box7DistributionCode",
        "box7IraSepSimple",
        "states",
      ],
      [...IDENTITY_META_KEYS],
    );

    const deduped = ingestNativePage({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      w2s: [w2Fixture],
      form1099Divs: [divFixture],
      form1099Ints: [intFixture],
      form1099Rs: [rFixture],
    });

    expect(deduped.w2s).toHaveLength(1);
    const w2 = W2Schema.parse(deduped.w2s[0]);
    expect(w2.employer).toBe("Hudson Valley Corp");
    expect(w2.box1WagesCents).toBe(12_500_050);
    expect(w2.box2FedWithheldCents).toBe(2_250_025);
    expect(w2.box3SsWagesCents).toBe(12_500_050);
    expect(w2.socialSecurityTaxWithheldCents).toBe(775_003);
    expect(w2.box7SocialSecurityTipsCents).toBe(35_000);
    expect(w2.box5MedicareWagesCents).toBe(12_850_050);
    expect(w2.box6MedicareWithheldCents).toBe(186_326);
    expect(w2.box10DependentCareBenefitsCents).toBe(250_000);
    expect(w2.box12).toEqual([{ code: "D", amountCents: 1_000_000 }]);
    expect(w2.box14Items).toEqual([{ code: "414H", amountCents: 120_000 }]);
    expect(w2.box13).toEqual({ statutoryEmployee: true, retirementPlan: true, thirdPartySickPay: false });
    expect(w2.state).toBe("NY");
    expect(w2.box16StateWagesCents).toBe(12_500_050);
    expect(w2.box17StateWithheldCents).toBe(640_000);
    expect(w2.additionalStates).toEqual([{ state: "NJ", incomeCents: 1_500_000, withheldCents: 75_000 }]);
    expect(w2.box18LocalWagesCents).toBe(9_500_000);
    expect(w2.box19YonkersWithheldCents).toBe(95_000);
    expect(w2.box19LocalWithheldCents).toBeUndefined();
    expect(w2.box20LocalityName).toBe("YON");

    expect(deduped.form1099Divs).toHaveLength(1);
    const div = Form1099DivSchema.parse(deduped.form1099Divs[0]);
    expect(div.payer).toBe("Fidelity Brokerage");
    expect(div.box1aOrdinaryDividendsCents).toBe(840_000);
    expect(div.box1bQualifiedDividendsCents).toBe(610_000);
    expect(div.box2aCapitalGainDistCents).toBe(230_000);
    expect(div.box2bUnrecap1250GainCents).toBe(45_025);
    expect(div.box2dCollectiblesGainCents).toBe(60_050);
    expect(div.box3NondividendDistributionsCents).toBe(32_575);
    expect(div.box4FedWithheldCents).toBe(40_000);
    expect(div.section199aDividendsCents).toBe(51_000);
    expect(div.box7ForeignTaxPaidCents).toBe(14_550);
    expect(div.exemptInterestDividendsCents).toBe(28_000);
    expect(div.box13SpecifiedPrivateActivityBondInterestCents).toBe(9_500);
    expect(div.usTreasuryDividendCents).toBe(62_000);
    expect(div.state).toBe("NY");
    expect(div.box16StateWithholdingCents).toBe(21_000);

    expect(deduped.form1099Ints).toHaveLength(1);
    const int = Form1099IntSchema.parse(deduped.form1099Ints[0]);
    expect(int.payer).toBe("Vanguard Bank");
    expect(int.box1InterestCents).toBe(320_040);
    expect(int.box2EarlyWithdrawalPenaltyCents).toBe(7_500);
    expect(int.box3UsTreasuryInterestCents).toBe(110_000);
    expect(int.box4FedWithheldCents).toBe(32_000);
    expect(int.box6ForeignTaxPaidCents).toBe(8_525);
    expect(int.box8TaxExemptInterestCents).toBe(44_000);
    expect(int.box9PrivateActivityBondInterestCents).toBe(11_000);
    expect(int.state).toBe("NY");
    expect(int.box17StateWithholdingCents).toBe(16_000);

    expect(deduped.form1099Rs).toHaveLength(1);
    const r = Form1099RSchema.parse(deduped.form1099Rs[0]);
    expect(r.payer).toBe("Schwab Retirement");
    expect(r.box1GrossDistributionCents).toBe(1_800_000);
    expect(r.box2aTaxableAmountCents).toBe(1_550_000);
    expect(r.box2bTaxableAmountNotDetermined).toBe(true);
    expect(r.box2bTotalDistribution).toBe(true);
    expect(r.box4FedWithheldCents).toBe(180_000);
    expect(r.box7DistributionCode).toBe("7");
    expect(r.iraSepSimple).toBe(true);
    expect(r.state).toBe("NY");
    expect(r.stateWithheldCents).toBe(62_000);
  });

  it("credits $950 on NY Form IT-201 Line 74 for native W-2 Box 20 YON and YONKERS without double-counting", () => {
    for (const locality of ["YON", "YONKERS"] as const) {
      const deduped = ingestNativePage({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        w2s: [
          {
            payerOrEmployerName: "Yonkers Employer LLC",
            box1Wages: "95,000.00",
            box2FedWithheld: "14,000.00",
            states: [{ box15State: "NY", box16StateWages: "95,000.00", box17StateWithheld: "5,000.00" }],
            locals: [{ box18LocalWages: "95,000.00", box19LocalWithheld: "950.00", box20LocalityName: locality }],
          },
        ],
      });
      const w2 = W2Schema.parse(deduped.w2s[0]);
      expect(w2.box18LocalWagesCents).toBe(9_500_000);
      expect(w2.box19YonkersWithheldCents).toBe(95_000);
      expect(w2.box19LocalWithheldCents).toBeUndefined();
      expect(w2.box20LocalityName).toBe(locality);

      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "NY",
        roundingMode: "wholeDollar",
        nyLocalResidency: { yonkersFullYearResident: true },
        w2s: [w2],
      });
      expect(result.invariants).toEqual([]);
      expect(result.state.lines.find((row) => row.line === "74")?.amountCents).toBe(95_000);
    }

    const mixed = ingestNativePage({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      w2s: [
        {
          payerOrEmployerName: "Multi Local Corp",
          box1Wages: "95,000.00",
          box2FedWithheld: "14,000.00",
          states: [{ box15State: "NY", box16StateWages: "95,000.00", box17StateWithheld: "5,000.00" }],
          locals: [
            { box18LocalWages: "95,000.00", box19LocalWithheld: "950.00", box20LocalityName: "YON" },
            { box18LocalWages: "20,000.00", box19LocalWithheld: "120.00", box20LocalityName: "PHILA" },
          ],
        },
      ],
    });
    const mixedW2 = W2Schema.parse(mixed.w2s[0]);
    expect(mixedW2.box19YonkersWithheldCents).toBe(95_000);
    expect(mixedW2.box19LocalWithheldCents).toBe(12_000);
    expect(mixedW2.box20LocalityName).toBe("PHILA");
    const mixedResult = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      nyLocalResidency: { yonkersFullYearResident: true },
      w2s: [mixedW2],
    });
    expect(mixedResult.state.lines.find((row) => row.line === "74")?.amountCents).toBe(95_000);
  });

  it("property: dedupe keys distinguish 1099-DIV Boxes 2b/2d/3, 1099-INT Box 6, 1099-R Box 2b total, and W-2 local/box13 fields", () => {
    runProperty({
      name: "newly-plumbed-fields-do-not-collide-in-dedupe",
      runs: 40,
      baseSeed: 0x5270_4179,
      generate: (rng) => ({
        baseAmt: rng.int(1_000, 50_000) * 100,
        deltaA: rng.int(100, 5_000) * 100,
        deltaB: rng.int(5_100, 10_000) * 100,
      }),
      check: (c) => {
        const divBase = Form1099DivSchema.parse({ id: "d0", payer: "Broker", box1aOrdinaryDividendsCents: c.baseAmt });
        const div2b = Form1099DivSchema.parse({ ...divBase, id: "d1", box2bUnrecap1250GainCents: c.deltaA });
        const div2d = Form1099DivSchema.parse({ ...divBase, id: "d2", box2dCollectiblesGainCents: c.deltaA });
        const div3 = Form1099DivSchema.parse({ ...divBase, id: "d3", box3NondividendDistributionsCents: c.deltaA });
        const divKeys = new Set([divBase, div2b, div2d, div3].map(form1099DivDedupKey));
        expect(divKeys.size).toBe(4);
        const divNative = new Set<object>([divBase, div2b, div2d, div3]);
        const divDeduped = dedupeExtractedRecords(
          { w2s: [], form1099Ints: [], form1099Divs: [div2b, div2d, div3] },
          undefined,
          undefined,
          divNative,
        );
        expect(divDeduped.form1099Divs).toHaveLength(3);

        const intBase = Form1099IntSchema.parse({ id: "i0", payer: "Bank", box1InterestCents: c.baseAmt });
        const intBox6A = Form1099IntSchema.parse({ ...intBase, id: "i1", box6ForeignTaxPaidCents: c.deltaA });
        const intBox6B = Form1099IntSchema.parse({ ...intBase, id: "i2", box6ForeignTaxPaidCents: c.deltaB });
        expect(form1099IntDedupKey(intBase)).not.toBe(form1099IntDedupKey(intBox6A));
        expect(form1099IntDedupKey(intBox6A)).not.toBe(form1099IntDedupKey(intBox6B));
        const intDeduped = dedupeExtractedRecords(
          { w2s: [], form1099Ints: [intBox6A, intBox6B], form1099Divs: [] },
          undefined,
          undefined,
          new Set<object>([intBox6A, intBox6B]),
        );
        expect(intDeduped.form1099Ints).toHaveLength(2);

        const rBase = Form1099RSchema.parse({
          id: "r0",
          payer: "Custodian",
          box1GrossDistributionCents: c.baseAmt,
          box7DistributionCode: "7",
        });
        const rTotal = Form1099RSchema.parse({ ...rBase, id: "r1", box2bTotalDistribution: true });
        expect(form1099RDedupKey(rBase)).not.toBe(form1099RDedupKey(rTotal));
        const rDeduped = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1099Rs: [rBase, rTotal] });
        expect(rDeduped.form1099Rs).toHaveLength(2);

        const wBase = W2Schema.parse({
          id: "w0",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: c.baseAmt,
          box2FedWithheldCents: 0,
          state: "NY",
        });
        const wLocalWages = W2Schema.parse({ ...wBase, id: "w1", box18LocalWagesCents: c.deltaA });
        const wLocality = W2Schema.parse({ ...wBase, id: "w2", box20LocalityName: "YON" });
        const wBox13Stat = W2Schema.parse({ ...wBase, id: "w3", box13: { statutoryEmployee: true } });
        const wBox13Ret = W2Schema.parse({ ...wBase, id: "w4", box13: { retirementPlan: true } });
        const wBox13Sick = W2Schema.parse({ ...wBase, id: "w5", box13: { thirdPartySickPay: true } });
        const wKeys = new Set([wBase, wLocalWages, wLocality, wBox13Stat, wBox13Ret, wBox13Sick].map(w2DedupKey));
        expect(wKeys.size).toBe(6);
      },
    });
  });

  it("preserves W-2 local wages, locality name, and box13 across same-doc supersession and disjoint-state merge", () => {
    const nyCopy = W2Schema.parse({
      id: "w-ny",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 10_000_000,
      box2FedWithheldCents: 1_500_000,
      state: "NY",
      box16StateWagesCents: 10_000_000,
      box17StateWithheldCents: 500_000,
      box18LocalWagesCents: 9_500_000,
      box19YonkersWithheldCents: 95_000,
      box20LocalityName: "YON",
      box13: { retirementPlan: true },
    });
    const fedOnlyCopy = W2Schema.parse({
      id: "w-fed",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 10_000_000,
      box2FedWithheldCents: 1_500_000,
      state: "NY",
      box16StateWagesCents: 10_000_000,
      box17StateWithheldCents: 500_000,
      box19YonkersWithheldCents: 95_000,
      box13: { retirementPlan: true },
    });
    const njCopy = W2Schema.parse({
      id: "w-nj",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 10_000_000,
      box2FedWithheldCents: 1_500_000,
      state: "NJ",
      box16StateWagesCents: 2_000_000,
      box17StateWithheldCents: 100_000,
      box13: { retirementPlan: true },
    });

    const docs: RecordDocIds = new WeakMap([
      [nyCopy, "doc:0"],
      [fedOnlyCopy, "doc:0"],
      [njCopy, "doc:0"],
    ]);

    const superseded = dedupeExtractedRecords(
      { w2s: [fedOnlyCopy, nyCopy], form1099Ints: [], form1099Divs: [] },
      undefined,
      undefined,
      undefined,
      docs,
    );
    expect(superseded.w2s).toHaveLength(1);
    expect(superseded.w2s[0]?.box18LocalWagesCents).toBe(9_500_000);
    expect(superseded.w2s[0]?.box20LocalityName).toBe("YON");

    const merged = dedupeExtractedRecords(
      { w2s: [njCopy, nyCopy], form1099Ints: [], form1099Divs: [] },
      undefined,
      undefined,
      undefined,
      docs,
    );
    expect(merged.w2s).toHaveLength(1);
    expect(merged.w2s[0]?.box18LocalWagesCents).toBe(9_500_000);
    expect(merged.w2s[0]?.box20LocalityName).toBe("YON");
    expect(merged.w2s[0]?.box19YonkersWithheldCents).toBe(95_000);
    expect(merged.w2s[0]?.box13).toEqual({ retirementPlan: true });
    expect(merged.w2s[0]?.additionalStates).toEqual([{ state: "NJ", incomeCents: 2_000_000, withheldCents: 100_000 }]);
  });

  it("remains backward compatible with saved return JSON omitting W-2 box13 and 1099-R box2bTotalDistribution", () => {
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Legacy Corp", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
      form1099Rs: [{ id: "r1", payer: "Legacy Plan", box1GrossDistributionCents: 1_000_000, box7DistributionCode: "7" }],
    });
    expect(parsed.w2s[0]?.box13).toBeUndefined();
    expect(parsed.form1099Rs[0]?.box2bTotalDistribution).toBeUndefined();
  });
});
