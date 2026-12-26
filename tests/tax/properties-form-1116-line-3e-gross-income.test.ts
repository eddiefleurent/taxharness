import { describe, expect, it } from "vitest";
import { FORM_1116_FIELDS, mapForm1116Fields } from "../../src/export/federal/f1116-fields.js";
import { FORM_1116_2026_FIELDS } from "../../src/export/federal/f1116-fields-2026.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const WAGES = 90_000;
const FOREIGN_DIVIDENDS = 10_000;
const STANDARD_DEDUCTION_2025 = 15_750;
const c = (dollars: number) => dollars * 100;

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: c(WAGES), box2FedWithheldCents: 0 }],
  form1099Divs: [
    {
      id: "d",
      payer: "Fund",
      box1aOrdinaryDividendsCents: c(FOREIGN_DIVIDENDS),
      box1bQualifiedDividendsCents: 0,
      box7ForeignTaxPaidCents: c(5_000),
      foreignPassiveIncomeCents: c(FOREIGN_DIVIDENDS),
    },
  ],
};

const lot = (id: string, proceeds: number, basis: number, term: "short" | "long" = "short") => ({
  id,
  description: `Lot ${id}`,
  term,
  dateAcquired: term === "short" ? "2025-01-06" : "2020-01-06",
  dateSold: "2025-05-06",
  proceedsCents: c(proceeds),
  costBasisCents: c(basis),
  reportedOn1099B: true,
  source: "1099-b" as const,
  broker: "Broker",
});

const k1 = { id: "k", entityName: "Partners", form: "1065" as const, materialParticipation: true };

interface HandWorkedCase {
  name: string;
  extra: Partial<TaxReturnInputDraft>;
  addedGross: number;
}

const HAND_WORKED: HandWorkedCase[] = [
  { name: "no other income", extra: {}, addedGross: 0 },
  {
    name: "capital losses over the $3,000 limit",
    extra: { capitalLots: [lot("a", 1_000, 9_000), lot("b", 0, 7_000, "long")] },
    addedGross: 0,
  },
  {
    name: "a $20,000 gain and a $12,000 loss",
    extra: { capitalLots: [lot("a", 25_000, 5_000), lot("b", 3_000, 15_000, "long")] },
    addedGross: 20_000,
  },
  {
    name: "a loss partly disallowed as a wash sale",
    extra: { capitalLots: [lot("a", 9_000, 4_000), { ...lot("b", 2_000, 6_000), washSaleDisallowedCents: c(1_500) }] },
    addedGross: 5_000,
  },
  {
    name: "gains used up by losses carried from earlier years",
    extra: {
      capitalLots: [lot("a", 8_000, 2_000)],
      priorShortTermLossCarryforwardCents: c(4_000),
      priorLongTermLossCarryforwardCents: c(11_000),
    },
    addedGross: 6_000,
  },
  {
    name: "section 1256 contracts with gains and losses",
    extra: {
      form6781: {
        contracts: [
          { description: "Up", gainCents: c(9_000) },
          { description: "Down", lossCents: c(14_000) },
        ],
      },
    },
    addedGross: 9_000,
  },
  {
    name: "section 1244 stock, a worthless security and a bad debt",
    extra: {
      section1244: { losses: [{ description: "Startup", proceedsCents: c(1_000), costBasisCents: c(61_000) }] },
      worthlessSecurities: [{ description: "Gone", costBasisCents: c(2_000), term: "long" }],
      nonbusinessBadDebts: [{ debtorName: "Friend", basisCents: c(1_000) }],
    },
    addedGross: 0,
  },
  {
    name: "trader mark-to-market gains and losses",
    extra: {
      traderMtm: {
        hasSection475Election: true,
        adjustments: [
          { description: "Win", proceedsCents: c(30_000), costBasisCents: c(12_000) },
          { description: "Lose", proceedsCents: c(5_000), costBasisCents: c(25_000) },
        ],
      },
    },
    addedGross: 18_000,
  },
  {
    name: "casualty gains reduced by casualty losses",
    extra: {
      form4684: {
        sectionBEvents: [
          { description: "Insured", costOrAdjustedBasisCents: c(4_000), insuranceOrReimbursementCents: c(11_000), holdingPeriod: "long" },
          {
            description: "Uninsured",
            costOrAdjustedBasisCents: c(5_000),
            insuranceOrReimbursementCents: 0,
            isTotalLossOrTheft: true,
            holdingPeriod: "long",
            propertyCategory: "business",
          },
        ],
      },
    },
    addedGross: 7_000,
  },
  { name: "a net section 1231 loss", extra: { form4797Section1231GainCents: -c(8_000) }, addedGross: 0 },
  {
    name: "Schedule C sales after returns and cost of goods sold but before expenses",
    extra: {
      scheduleCBusinesses: [
        {
          owner: "primary",
          grossReceiptsCents: c(300_000),
          returnsAndAllowancesCents: c(10_000),
          costOfGoodsSoldCents: c(90_000),
          otherIncomeCents: c(2_000),
          suppliesCents: c(60_000),
          wagesCents: c(80_000),
          homeOfficeCents: c(3_000),
        },
      ],
    },
    addedGross: 202_000,
  },
  {
    name: "Form 1099-NEC and 1099-K income before manually entered expenses",
    extra: {
      form1099Necs: [{ id: "n", payer: "Client", box1NonemployeeCompensationCents: c(40_000) }],
      form1099Ks: [{ id: "p", payerName: "Processor", box1aGrossAmountCents: c(6_000) }],
      scheduleCExpensesCents: c(31_000),
    },
    addedGross: 46_000,
  },
  {
    name: "a business with mileage and depreciation",
    extra: {
      scheduleCBusinesses: [{ owner: "primary", grossReceiptsCents: c(50_000), businessMiles: 10_000, vehicleMethod: "standard_mileage" }],
      form4562: { assets: [{ costBasisCents: c(12_000), recoveryPeriodYears: 5, section179ElectedCents: c(12_000) }] },
    },
    addedGross: 50_000,
  },
  {
    name: "farm sales after resale cost but before expenses",
    extra: {
      scheduleF: {
        livestockResaleSalesCents: c(30_000),
        livestockResaleCostCents: c(12_000),
        raisedProductsSalesCents: c(25_000),
        otherFarmExpensesCents: c(38_000),
      },
    },
    addedGross: 43_000,
  },
  {
    name: "rents and royalties before expenses, including a suspended rental loss",
    extra: {
      scheduleEProperties: [
        { name: "Duplex", rentsReceivedCents: c(24_000), repairsCents: c(70_000) },
        { name: "Wells", isRoyalty: true, royaltiesReceivedCents: c(5_000), otherExpensesCents: c(1_500) },
      ],
    },
    addedGross: 29_000,
  },
  {
    name: "passive activities, one with a loss and an earlier suspended loss",
    extra: {
      passiveActivities: [
        { id: "p1", name: "Up", currentIncomeOrLossCents: c(9_000), priorSuspendedLossCents: c(4_000) },
        { id: "p2", name: "Down", currentIncomeOrLossCents: -c(6_000) },
      ],
    },
    addedGross: 9_000,
  },
  {
    name: "K-1 boxes before losses in other boxes",
    extra: {
      scheduleK1s: [
        {
          ...k1,
          ordinaryBusinessCents: c(16_000),
          netRentalRealEstateCents: -c(7_000),
          guaranteedPaymentsCents: c(5_000),
          interestCents: c(300),
          netShortTermCapitalGainCents: -c(2_000),
          netLongTermCapitalGainCents: c(4_000),
        },
      ],
    },
    addedGross: 25_300,
  },
  {
    name: "a passive K-1 with a trade loss and a section 1231 gain",
    extra: {
      scheduleK1s: [{ ...k1, materialParticipation: false, ordinaryBusinessCents: -c(10_000), netSection1231GainCents: c(15_000) }],
    },
    addedGross: 15_000,
  },
  {
    name: "oil and gas income before drilling costs and depletion",
    extra: {
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Working",
            grossIncomeCents: c(20_000),
            operatingExpensesCents: c(4_000),
            intangibleDrillingCostsCents: c(9_000),
          },
          { propertyName: "Limited", limitedLiability: true, grossIncomeCents: c(7_000), operatingExpensesCents: c(9_000) },
          { propertyName: "Royalty", isWorkingInterest: false, grossIncomeCents: c(3_000) },
        ],
      },
    },
    addedGross: 30_000,
  },
  { name: "a net operating loss carryforward", extra: { nolCarryforward: { post2017CarryforwardCents: c(30_000) } }, addedGross: 0 },
  {
    name: "an excess business loss added back on Schedule 1, line 8p",
    extra: { scheduleCBusinesses: [{ owner: "primary", grossReceiptsCents: c(100_000), wagesCents: c(600_000) }] },
    addedGross: 100_000,
  },
];

const round = (numerator: number, denominator: number) => Math.round(numerator / denominator);

function form1116Of(draft: TaxReturnInputDraft) {
  const parsed = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(parsed);
  return { result, form: result.federal.form1116, mapped: mapForm1116Fields(parsed, result) };
}

const grossCodes = (result: ReturnType<typeof calculateReturn>) =>
  result.warnings
    .map((warning) => warning.code)
    .filter((code) => ["FTC_FORM_1116_GROSS_INCOME_REVIEW", "FTC_FORM_1116_LINE_2_REVIEW"].includes(code));

describe("Form 1116 line 3e is gross income from all sources", () => {
  it("keeps loss-only sales out of gross income across separately rounded Schedule D lines", () => {
    for (const fraction of [1, 25, 49, 50, 51, 74, 99]) {
      for (const roundingMode of ROUNDING_MODES) {
        const capitalLots = (["short", "long"] as const).map((term) => ({
          ...lot(term, 900, 1_000, term),
          costBasisCents: c(1_000) + fraction,
        }));
        const { result, form, mapped } = form1116Of({ ...BASE, roundingMode, capitalLots });
        expect(result.invariants).toEqual([]);
        expect(form?.worldwideGrossIncomeCents).toBe(c(100_000));
        expect(mapped.text[FORM_1116_FIELDS.line3eColA]?.replace(/\.00$/, "")).toBe("100,000");
      }
    }
  });

  it.each(HAND_WORKED)("counts $name", ({ extra, addedGross }) => {
    for (const roundingMode of ROUNDING_MODES) {
      const { result, form, mapped } = form1116Of({ ...BASE, ...extra, roundingMode });
      const line3e = WAGES + FOREIGN_DIVIDENDS + addedGross;
      expect(result.invariants).toEqual([]);
      expect(form?.worldwideGrossIncomeCents).toBe(c(line3e));
      expect(mapped.divergence).toBeUndefined();
      expect(mapped.text[FORM_1116_FIELDS.line3eColA]?.replace(/\.00$/, "")).toBe(line3e.toLocaleString("en-US"));
      const unit = roundingMode === "cents" ? 1 : 100;
      expect(form?.allocatedDeductionCents).toBe(round(c(STANDARD_DEDUCTION_2025) * FOREIGN_DIVIDENDS, line3e * unit) * unit);
    }
  });

  it("matches a credit worked by hand for a business with $240,000 of expenses", () => {
    const { result, form } = form1116Of({
      ...BASE,
      taxYear: 2024,
      roundingMode: "wholeDollar",
      w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: c(30_000), box2FedWithheldCents: 0 }],
      scheduleCBusinesses: [{ owner: "primary", grossReceiptsCents: c(300_000), suppliesCents: c(240_000) }],
    });
    expect(form?.worldwideGrossIncomeCents).toBe(c(340_000));
    expect(form?.allocatedDeductionCents).toBe(c(429));
    expect(form?.netForeignPassiveIncomeCents).toBe(c(9_571));
    expect(result.federal.taxableIncomeCents).toBe(c(70_009));
    expect(result.federal.incomeTaxCents).toBe(c(10_459));
    expect(result.federal.foreignTaxCreditCents).toBe(c(1_430));
    expect(form?.carryforwardOutCents).toBe(c(3_570));
  });

  it("adds gains, sales and rents and ignores losses and expenses in any mix", () => {
    runProperty({
      name: "form1116-line-3e-gross-mix",
      runs: 150,
      baseSeed: 0x1116_3e,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        status: rng.pick(["single", "mfj", "mfs", "hoh"] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        lots: Array.from({ length: rng.int(0, 5) }, () => ({
          proceeds: rng.int(0, 40_000),
          basis: rng.int(0, 40_000),
          term: rng.pick(["short", "long"] as const),
          spouse: rng.bool(0.3),
        })),
        shops: Array.from({ length: rng.int(0, 3) }, () => ({
          sales: rng.int(50_000, 200_000),
          goods: rng.int(0, 50_000),
          expenses: rng.int(0, 90_000),
          spouse: rng.bool(0.3),
        })),
        rentals: Array.from({ length: rng.int(0, 3) }, () => ({ rent: rng.int(0, 40_000), expenses: rng.int(0, 60_000) })),
        farm: { sales: rng.int(0, 50_000), expenses: rng.int(0, 60_000) },
        carriedLoss: rng.int(0, 20_000),
      }),
      check: (m) => {
        const mine = <T extends { spouse: boolean }>(rows: T[]) => rows.filter((row) => m.status === "mfj" || !row.spouse);
        const ownerOf = (spouse: boolean) => (spouse ? ("spouse" as const) : ("primary" as const));
        const { result, form, mapped } = form1116Of({
          ...BASE,
          taxYear: m.year,
          filingStatus: m.status,
          roundingMode: m.roundingMode,
          capitalLots: m.lots.map((row, i) => ({
            ...lot(`l${i}`, row.proceeds, row.basis, row.term),
            owner: ownerOf(row.spouse),
            dateAcquired: row.term === "short" ? `${m.year}-01-06` : "2020-01-06",
            dateSold: `${m.year}-05-06`,
          })),
          scheduleCBusinesses: m.shops.map((row) => ({
            owner: ownerOf(row.spouse),
            grossReceiptsCents: c(row.sales),
            costOfGoodsSoldCents: c(row.goods),
            suppliesCents: c(row.expenses),
          })),
          scheduleEProperties: m.rentals.map((row, i) => ({
            name: `Rental ${i}`,
            rentsReceivedCents: c(row.rent),
            repairsCents: c(row.expenses),
          })),
          scheduleF: { raisedProductsSalesCents: c(m.farm.sales), otherFarmExpensesCents: c(m.farm.expenses) },
          priorLongTermLossCarryforwardCents: c(m.carriedLoss),
        });
        let gross = WAGES + FOREIGN_DIVIDENDS + m.farm.sales;
        for (const row of mine(m.lots)) if (row.proceeds > row.basis) gross += row.proceeds - row.basis;
        for (const row of mine(m.shops)) gross += row.sales - row.goods;
        for (const row of m.rentals) gross += row.rent;
        expect(result.invariants).toEqual([]);
        expect(form?.worldwideGrossIncomeCents).toBe(c(gross));
        const line3e = m.year === 2026 ? FORM_1116_2026_FIELDS.line3eColA : FORM_1116_FIELDS.line3eColA;
        expect(mapped.text[line3e]?.replace(/\.00$/, "")).toBe(gross.toLocaleString("en-US"));
      },
    });
  });

  it("equals total income to the cent when the return has gains but no losses or expenses", () => {
    runProperty({
      name: "form1116-line-3e-no-losses",
      runs: 80,
      baseSeed: 0x1116_70,
      generate: (rng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        gains: Array.from({ length: rng.int(1, 6) }, () => ({ proceeds: rng.int(2_000_000, 4_000_000), basis: rng.int(0, 1_999_999) })),
        ordinary: rng.int(1, 9_999_999),
        rental: rng.int(1, 9_999_999),
        payments: rng.int(1, 9_999_999),
      }),
      check: (m) => {
        const { result, form } = form1116Of({
          ...BASE,
          roundingMode: m.roundingMode,
          capitalLots: m.gains.map((row, i) => ({ ...lot(`g${i}`, 0, 0), proceedsCents: row.proceeds, costBasisCents: row.basis })),
          scheduleK1s: [
            { ...k1, ordinaryBusinessCents: m.ordinary, netRentalRealEstateCents: m.rental, guaranteedPaymentsCents: m.payments },
          ],
        });
        expect(form?.worldwideGrossIncomeCents).toBe(result.federal.totalIncomeCents);
      },
    });
  });

  it("uses the same gross income for every category and for the AMT credit", () => {
    const shop = { owner: "primary" as const, grossReceiptsCents: c(400_000), suppliesCents: c(350_000) };
    const draft: TaxReturnInputDraft = {
      ...BASE,
      w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: c(200_000), box2FedWithheldCents: 0 }],
      foreignGeneralIncomeCents: c(50_000),
      foreignGeneralTaxPaidCents: c(30_000),
      foreignBranchIncomeCents: c(20_000),
      foreignBranchTaxPaidCents: c(9_000),
      foreignSection951aIncomeCents: c(5_000),
      foreignSection951aTaxPaidCents: c(4_000),
      isoBargainElementCents: c(390_000),
      scheduleCBusinesses: [shop],
    };
    const { result, mapped } = form1116Of(draft);
    const { form1116, form1116General, form1116ForeignBranch, form1116Section951a, form6251 } = result.federal;
    const line3e = 200_000 + FOREIGN_DIVIDENDS + 400_000;
    const baskets = [form1116, form1116General, form1116ForeignBranch, form1116Section951a];
    expect(baskets.map((basket) => basket?.worldwideGrossIncomeCents)).toEqual(baskets.map(() => c(line3e)));
    const copies = [mapped, ...(mapped.extraCopies ?? []).map((copy) => copy.values)];
    expect(copies.map((copy) => copy.text[FORM_1116_FIELDS.line3eColA])).toEqual(baskets.map(() => `${line3e.toLocaleString("en-US")}.00`));

    expect(form6251?.deductionAddBackCents).toBe(c(STANDARD_DEDUCTION_2025));
    expect(form6251?.amtForm1116Baskets?.tentativeMinimumTaxCapAppliedCents).toBe(0);
    const itemized = form1116Of({ ...draft, itemizedDeductionsCents: c(60_000), electItemized: true }).result.federal;
    const amt = itemized.form6251;
    const amtGross = line3e + 390_000;
    const amtDeduction = itemized.deductionCents / 100;
    const netForeign = 50_000 - (amtDeduction * 50_000) / amtGross;
    const amtLimit = ((amt?.tentativeMinimumTaxBeforeFtcCents ?? 0) * netForeign) / ((amt?.amtiCents ?? 0) / 100);
    expect(Math.abs((amt?.amtForm1116Baskets?.generalAllowedCreditCents ?? 0) - amtLimit)).toBeLessThan(2);
  });

  it("flags net-only business income and foreign business expenses that were not entered", () => {
    const manual = grossCodes(form1116Of({ ...BASE, scheduleCNetProfitCents: c(20_000) }).result);
    expect(manual).toEqual(["FTC_FORM_1116_GROSS_INCOME_REVIEW"]);
    expect(grossCodes(form1116Of({ ...BASE, scheduleK1s: [{ ...k1, ordinaryBusinessCents: c(5_000) }] }).result)).toEqual([
      "FTC_FORM_1116_GROSS_INCOME_REVIEW",
    ]);
    expect(grossCodes(form1116Of({ ...BASE, scheduleK1s: [{ ...k1, interestCents: c(5_000) }] }).result)).toEqual([]);
    const shop = [{ owner: "primary" as const, grossReceiptsCents: c(80_000), suppliesCents: c(30_000) }];
    expect(grossCodes(form1116Of({ ...BASE, scheduleCBusinesses: shop }).result)).toEqual([]);
    const foreignShop = { ...BASE, scheduleCBusinesses: shop, foreignGeneralIncomeCents: c(80_000), foreignGeneralTaxPaidCents: c(9_000) };
    expect(grossCodes(form1116Of(foreignShop).result)).toEqual(["FTC_FORM_1116_LINE_2_REVIEW"]);
    expect(grossCodes(form1116Of({ ...foreignShop, foreignGeneralExpensesCents: 0 }).result)).toEqual([]);
    const readiness = filingReadiness(TaxReturnInputSchema.parse(foreignShop), calculateReturn(foreignShop));
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.map((r) => r.code)).toContain("FTC_FORM_1116_LINE_2_REVIEW");
    const readinessZeroExpenses = filingReadiness(
      TaxReturnInputSchema.parse({ ...foreignShop, foreignGeneralExpensesCents: 0 }),
      calculateReturn({ ...foreignShop, foreignGeneralExpensesCents: 0 }),
    );
    expect(JSON.stringify(readinessZeroExpenses.reasons)).not.toContain("FTC_FORM_1116");
    const readinessConfirmed = filingReadiness(
      TaxReturnInputSchema.parse({ ...foreignShop, reviewedWarnings: ["FTC_FORM_1116_LINE_2_REVIEW"] }),
      calculateReturn(foreignShop),
    );
    expect(JSON.stringify(readinessConfirmed.reasons)).not.toContain("FTC_FORM_1116");
    const { form1099Divs: _dividends, ...noForeignTax } = BASE;
    expect(grossCodes(calculateReturn({ ...noForeignTax, scheduleCNetProfitCents: c(20_000) }))).toEqual([]);
  });
});
