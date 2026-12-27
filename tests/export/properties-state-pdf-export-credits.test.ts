import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS } from "../../src/export/acroform-manifest.js";
import type { OfficialStateTemplates } from "../../src/export/states/state-acroform-registry.js";
import { MA_FORM1_FIELDS, NC_D400_FIELDS, NC_SCHEDULE_PN_FIELDS, NY_IT201_FIELDS } from "../../src/export/states/state-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const IRS_KEYS = ["f1040", "f1040sb", "f1040sd", "f8949"] as const;
const hasRealAssets =
  IRS_KEYS.every((k) => existsSync(resolve(FORMS_DIR, `${k}.pdf`))) &&
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS.every((k) => existsSync(resolve(FORMS_DIR, "states", `${k}.pdf`)));

function loadTemplates(): OfficialIrsTemplates {
  const stateTemplates = Object.fromEntries(
    OFFICIAL_STATE_FORM_TEMPLATE_KEYS.map((k) => [k, readFileSync(resolve(FORMS_DIR, "states", `${k}.pdf`))]),
  ) as OfficialStateTemplates;
  const irs = Object.fromEntries(IRS_KEYS.map((k) => [k, readFileSync(resolve(FORMS_DIR, `${k}.pdf`))]));
  return { ...irs, stateTemplates } as unknown as OfficialIrsTemplates;
}

async function fillAndRead(draft: TaxReturnInputDraft): Promise<Record<string, string>> {
  const input = TaxReturnInputSchema.parse(draft);
  const filled = await fillOfficialIrsForms(input, calculateReturn(input), loadTemplates());
  const doc = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
  const values: Record<string, string> = {};
  for (const field of doc.getForm().getFields()) if (field instanceof PDFTextField) values[field.getName()] = field.getText() ?? "";
  return values;
}

const hohWithChild = (state: "NY" | "MA", age: number): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "hoh",
  state,
  roundingMode: "wholeDollar",
  federalDependentCredits: {
    primaryTin: "work_ssn",
    spouseTin: "work_ssn",
    specialSituations: false,
    dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age }],
  },
  w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 6_000_000, box2FedWithheldCents: 0, state }],
});

const ncSingle = (extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft =>
  ({
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
    ...extra,
  }) as TaxReturnInputDraft;

describe.skipIf(!hasRealAssets)("official state PDFs report gross tax and credits on their own lines", () => {
  it("NY IT-201 keeps gross tax on line 46 and shows the Empire State Child Credit as a payment", async () => {
    const v = await fillAndRead(hohWithChild("NY", 4));
    const F = NY_IT201_FIELDS;
    expect(v[`ny_it201.${F.totalNysTax}`]).toBe("2382");
    expect(v[`ny_it201.${F.esccCredit}`]).toBe("330");
    expect(v[`ny_it201.${F.totalPayments}`]).toBe("330");
  });

  it("MA Form 1 keeps gross tax on lines 28/32/37 and the child and family credit on lines 46/48/51", async () => {
    const v = await fillAndRead(hohWithChild("MA", 3));
    const F = MA_FORM1_FIELDS;
    for (const f of [F.totalTax, F.taxAfterCredits, F.totalTaxLine37]) expect(v[`ma_form1.${f}`]).toBe("2510");
    expect(v[`ma_form1.${F.childFamilyCredit}`]).toBe("440");
    expect(v[`ma_form1.${F.totalRefundableCredits}`]).toBe("440");
    expect(v[`ma_form1.${F.totalPayments}`]).toBe("440");
  });

  it("NC D-400 shows tax before credits, the other-state credit, and tax after credits on lines 15-17", async () => {
    const v = await fillAndRead(
      ncSingle({
        partYearStates: [
          { state: "NC", residency: "full_year" },
          {
            state: "SC",
            residency: "nonresident",
            stateSourceIncomeCents: 5_000_000,
            doubleTaxedIncomeCents: 5_000_000,
            actualOtherStateTaxPaidCents: 150_000,
          },
        ],
      } as Partial<TaxReturnInputDraft>),
    );
    const F = NC_D400_FIELDS;
    expect(v[`nc_d400.${F.incomeTax}`]).toBe("3708");
    expect(v[`nc_d400.${F.taxCredits}`]).toBe("1500");
    expect(v[`nc_d400.${F.taxAfterCredits}`]).toBe("2208");
  });

  it("NC Schedule PN columns use NC-adjusted income, excluding U.S. Treasury interest", async () => {
    const v = await fillAndRead(
      ncSingle({
        form1099Ints: [{ id: "i", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_000_000 }],
        partYearStates: [
          { state: "NC", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 5_000_000 },
        ],
      } as Partial<TaxReturnInputDraft>),
    );
    const F = NC_SCHEDULE_PN_FIELDS;
    expect(v[`nc_d400_pn.${F.line22NcIncome}`]).toBe("50000");
    expect(v[`nc_d400_pn.${F.line23AllIncome}`]).toBe("100000");
    expect(v[`nc_d400_pn.${F.colBTotal}`]).toBe("50000");
    expect(v[`nc_d400_pn.${F.colATotal}`]).toBe("100000");
  });

  it("NC Schedule PN and D-400 ratio exclude taxable Social Security from the NC-adjusted basis", async () => {
    const v = await fillAndRead(
      ncSingle({
        ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
        partYearStates: [
          { state: "NC", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 5_000_000 },
        ],
      } as Partial<TaxReturnInputDraft>),
    );
    const PN = NC_SCHEDULE_PN_FIELDS;
    expect(v[`nc_d400_pn.${PN.line22NcIncome}`]).toBe("50000");
    expect(v[`nc_d400_pn.${PN.line23AllIncome}`]).toBe("100000");
    expect(v[`nc_d400_pn.${PN.line24Percentage}`]).toBe("0.5000");
    expect(v[`nc_d400_pn.${PN.line19cColumnA}`]).toBe("17000");
    expect(v[`nc_d400.${NC_D400_FIELDS.partYearRatio}`]).toBe("0.5000");
  });

  it("NC ratio basis subtracts U.S. Treasury interest and Social Security but no federal adjustments (engine and PDF agree)", async () => {
    const v = await fillAndRead(
      ncSingle({
        form1099Ints: [{ id: "i", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_000_000 }],
        ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
        adjustmentsToIncomeCents: 500_000,
        partYearStates: [
          { state: "NC", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 5_000_000 },
        ],
      } as Partial<TaxReturnInputDraft>),
    );
    const PN = NC_SCHEDULE_PN_FIELDS;
    expect(v[`nc_d400_pn.${PN.line22NcIncome}`]).toBe("50000");
    expect(v[`nc_d400_pn.${PN.line23AllIncome}`]).toBe("100000");
    expect(v[`nc_d400_pn.${PN.line24Percentage}`]).toBe("0.5000");
    expect(v[`nc_d400_pn.${PN.line19cColumnA}`]).toBe("17000");
    expect(v[`nc_d400.${NC_D400_FIELDS.partYearRatio}`]).toBe("0.5000");
  });

  it("MA Form 1 line 28 is gross tax, line 29 is the Limited Income Credit, lines 32/37 are post-credit tax", async () => {
    const v = await fillAndRead({
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 820_000, box2FedWithheldCents: 0, state: "MA" }],
    } as TaxReturnInputDraft);
    const F = MA_FORM1_FIELDS;
    expect(v[`ma_form1.${F.totalTax}`]).toBe("159");
    expect(v[`ma_form1.${F.limitedIncomeCredit}`]).toBe("139");
    expect(v[`ma_form1.${F.taxAfterCredits}`]).toBe("20");
    expect(v[`ma_form1.${F.totalTaxLine37}`]).toBe("20");
  });

  it("NY IT-201 line 68 shows the $200 college tuition credit", async () => {
    const v = await fillAndRead({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 0,
          state: "NY",
          box16StateWagesCents: 5_000_000,
          box17StateWithheldCents: 0,
        },
      ],
      form8863: {
        students: [
          { id: "s1", creditType: "aotc", qualifiedExpensesCents: 300_000, nyQualifiedTuitionCents: 300_000, meetsAotcEligibility: false },
        ],
      },
    } as TaxReturnInputDraft);
    const F = NY_IT201_FIELDS;
    expect(v[`ny_it201.${F.tuitionCredit}`]).toBe("200");
    expect(v[`ny_it201.${F.totalPayments}`]).toBe("200");
  });

  it("NY IT-201 line 64 shows the child and dependent care credit alongside line 63 ESCC", async () => {
    const v = await fillAndRead({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 0,
          state: "NY",
          box16StateWagesCents: 5_000_000,
          box17StateWithheldCents: 0,
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ qualifyingChildUnder17: true, age: 5, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
    } as TaxReturnInputDraft);
    const F = NY_IT201_FIELDS;
    expect(v[`ny_it201.${F.cdccCredit}`]).toBe("600");
    expect(v[`ny_it201.${F.esccCredit}`]).toBe("330");
    expect(v[`ny_it201.${F.totalPayments}`]).toBe("930");
  });
});
