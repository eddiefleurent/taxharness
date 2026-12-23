import { existsSync, readFileSync } from "node:fs";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS, SCHEDULE_8812_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { app } from "../../src/server/app.js";
import {
  type FederalDependent,
  type FederalDependentCreditsInput,
  FILING_STATUSES,
  TAX_YEARS,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);

const qualifyingChild: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };

const makeCredits = (children: number, others = 0): FederalDependentCreditsInput => ({
  dependents: [
    ...Array<FederalDependent>(children).fill(qualifyingChild),
    ...Array<FederalDependent>(others).fill({ ...qualifyingChild, qualifyingChildUnder17: false }),
  ],
  primaryTin: "work_ssn",
  spouseTin: "work_ssn",
  specialSituations: false,
});

const MAX_ACTC_PER_CHILD_CENTS: Record<TaxYear, number> = {
  2022: d(1_500),
  2023: d(1_600),
  2024: d(1_700),
  2025: d(1_700),
  2026: d(1_700),
};

describe("Schedule 8812 Part II-B payroll-alternative ACTC (2022-2026)", () => {
  it("awards payroll-tax ACTC when earned income is at or below $2,500 across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const result = calculateReturn({
        taxYear,
        filingStatus: "mfs",
        roundingMode: "cents",
        state: "none",
        w2s: [
          {
            id: "w2-low",
            employer: "Synthetic employer",
            owner: "primary",
            box1WagesCents: d(2_000),
            box2FedWithheldCents: d(100),
            box3SsWagesCents: d(2_000),
            socialSecurityTaxWithheldCents: d(124),
            box5MedicareWagesCents: d(2_000),
            box6MedicareWithheldCents: d(29),
          },
        ],
        federalDependentCredits: makeCredits(3),
      });

      expect(result.invariants).toEqual([]);
      expect(result.federal.dependentCredits.finding).toBeUndefined();
      expect(result.federal.childTaxCreditAndOdcCents).toBe(0);
      expect(result.federal.additionalChildTaxCreditCents).toBe(d(153));
      const lines = result.federal.dependentCredits.schedule8812!.lines;
      expect(lines["16b"]).toBe(3 * MAX_ACTC_PER_CHILD_CENTS[taxYear]);
      expect(lines[19]).toBeUndefined();
      expect(lines[20]).toBe(0);
      expect(lines[21]).toBe(d(153));
      expect(lines[22]).toBe(0);
      expect(lines[23]).toBe(d(153));
      expect(lines[24]).toBe(0);
      expect(lines[25]).toBe(d(153));
      expect(lines[26]).toBe(d(153));
      expect(lines[27]).toBe(d(153));
      expect(result.federal.refundOrOwedCents).toBe(d(253));
    }
  });

  it("picks Part II-B line 25 over Part II-A line 20 when payroll taxes beat 15% of excess earned income", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfs",
      roundingMode: "cents",
      state: "none",
      w2s: [
        {
          id: "w2-1",
          employer: "Synthetic employer",
          owner: "primary",
          box1WagesCents: d(3_000),
          box2FedWithheldCents: 0,
          box3SsWagesCents: d(3_000),
          socialSecurityTaxWithheldCents: d(186),
          box5MedicareWagesCents: d(3_000),
          box6MedicareWithheldCents: 43_50,
        },
      ],
      federalDependentCredits: makeCredits(3),
    });

    expect(result.invariants).toEqual([]);
    expect(result.federal.dependentCredits.finding).toBeUndefined();
    const lines = result.federal.dependentCredits.schedule8812!.lines;
    expect(lines[19]).toBe(d(500));
    expect(lines[20]).toBe(d(75));
    expect(lines[21]).toBe(229_50);
    expect(lines[22]).toBe(0);
    expect(lines[23]).toBe(229_50);
    expect(lines[24]).toBe(0);
    expect(lines[25]).toBe(229_50);
    expect(lines[26]).toBe(229_50);
    expect(lines[27]).toBe(229_50);
    expect(result.federal.additionalChildTaxCreditCents).toBe(229_50);
  });

  it("keeps Part II-A line 20 when EIC exceeds payroll taxes so line 25 floors at zero", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [
        {
          id: "w2-eic",
          employer: "Synthetic employer",
          owner: "primary",
          box1WagesCents: d(12_000),
          box2FedWithheldCents: d(200),
          box3SsWagesCents: d(12_000),
          socialSecurityTaxWithheldCents: d(744),
          box5MedicareWagesCents: d(12_000),
          box6MedicareWithheldCents: d(174),
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 3 },
      federalDependentCredits: makeCredits(3),
    });

    expect(result.invariants).toEqual([]);
    expect(result.federal.dependentCredits.finding).toBeUndefined();
    expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(d(918));
    const lines = result.federal.dependentCredits.schedule8812!.lines;
    expect(lines[19]).toBe(d(9_500));
    expect(lines[20]).toBe(d(1_425));
    expect(lines[21]).toBe(d(918));
    expect(lines[22]).toBe(0);
    expect(lines[23]).toBe(d(918));
    expect(lines[24]).toBe(result.federal.earnedIncomeCreditCents);
    expect(lines[25]).toBe(0);
    expect(lines[26]).toBe(d(1_425));
    expect(lines[27]).toBe(d(1_425));
    expect(result.federal.additionalChildTaxCreditCents).toBe(d(1_425));
  });

  it("subtracts excess Social Security tax withholding (Schedule 3 line 11) on Schedule 8812 line 24", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [
        {
          id: "w2-a",
          employer: "Employer A",
          owner: "primary",
          box1WagesCents: d(2_000),
          box2FedWithheldCents: 0,
          box3SsWagesCents: d(96_774),
          socialSecurityTaxWithheldCents: d(6_000),
          box5MedicareWagesCents: d(2_000),
          box6MedicareWithheldCents: d(29),
        },
        {
          id: "w2-b",
          employer: "Employer B",
          owner: "primary",
          box1WagesCents: d(2_000),
          box2FedWithheldCents: 0,
          box3SsWagesCents: d(96_774),
          socialSecurityTaxWithheldCents: d(6_000),
          box5MedicareWagesCents: d(2_000),
          box6MedicareWithheldCents: d(29),
        },
      ],
      federalDependentCredits: makeCredits(3),
    });

    expect(result.invariants).toEqual([]);
    expect(result.federal.dependentCredits.finding).toBeUndefined();
    expect(result.federal.excessSocialSecurityCreditCents).toBe(108_180);
    const lines = result.federal.dependentCredits.schedule8812!.lines;
    expect(lines[17]).toBe(d(5_100));
    expect(lines[20]).toBe(d(225));
    expect(lines[21]).toBe(d(12_058));
    expect(lines[22]).toBe(0);
    expect(lines[23]).toBe(d(12_058));
    expect(lines[24]).toBe(108_180);
    expect(lines[25]).toBe(1_097_620);
    expect(lines[26]).toBe(1_097_620);
    expect(lines[27]).toBe(d(5_100));
  });

  it("feeds deductible half of self-employment tax (Schedule 1 line 15) into Schedule 8812 line 22", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      scheduleCNetProfitCents: d(3_000),
      federalDependentCredits: makeCredits(3),
    });

    expect(result.invariants).toEqual([]);
    expect(result.federal.dependentCredits.finding).toBeUndefined();
    expect(result.federal.seTaxCents).toBe(42_388);
    expect(result.federal.deductibleHalfSeTaxCents).toBe(21_194);
    const lines = result.federal.dependentCredits.schedule8812!.lines;
    expect(lines["18a"]).toBe(278_806);
    expect(lines[19]).toBe(28_806);
    expect(lines[20]).toBe(4_321);
    expect(lines[21]).toBe(0);
    expect(lines[22]).toBe(21_194);
    expect(lines[23]).toBe(21_194);
    expect(lines[24]).toBe(0);
    expect(lines[25]).toBe(21_194);
    expect(lines[26]).toBe(21_194);
    expect(lines[27]).toBe(21_194);
    expect(result.federal.additionalChildTaxCreditCents).toBe(21_194);
  });

  it("reconciles Form 8959 Additional Medicare Tax withholding and liability on Schedule 8812 line 21", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfs",
      roundingMode: "cents",
      state: "none",
      w2s: [
        {
          id: "w2-med",
          employer: "Synthetic employer",
          owner: "primary",
          box1WagesCents: d(3_000),
          box2FedWithheldCents: 0,
          box3SsWagesCents: 0,
          socialSecurityTaxWithheldCents: 0,
          box5MedicareWagesCents: d(210_000),
          box6MedicareWithheldCents: d(3_135),
        },
      ],
      federalDependentCredits: makeCredits(3),
    });

    expect(result.invariants).toEqual([]);
    expect(result.federal.additionalMedicareWithheldCents).toBe(d(90));
    expect(result.federal.additionalMedicareTaxCents).toBe(d(765));
    const lines = result.federal.dependentCredits.schedule8812!.lines;
    expect(lines[20]).toBe(d(75));
    expect(lines[21]).toBe(d(3_810));
    expect(lines[25]).toBe(d(3_810));
    expect(lines[26]).toBe(d(3_810));
    expect(lines[27]).toBe(d(3_810));
  });

  it("emits an advisory warning (not an invariant or blocking finding) for W-2 Box 12 uncollected FICA codes", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [
        {
          id: "w2-uncollected",
          employer: "Synthetic employer",
          owner: "primary",
          box1WagesCents: d(4_000),
          box2FedWithheldCents: 0,
          socialSecurityTaxWithheldCents: d(248),
          box6MedicareWithheldCents: d(58),
          box12: [{ code: "M", amountCents: d(40) }],
        },
      ],
      federalDependentCredits: makeCredits(3),
    });

    expect(result.invariants).toEqual([]);
    expect(result.federal.dependentCredits.finding).toBeUndefined();
    expect(result.warnings.some((w) => w.code === "SCHEDULE_8812_UNCOLLECTED_FICA")).toBe(true);
    expect(result.federal.dependentCredits.schedule8812?.lines[22]).toBe(d(40));
    expect(result.federal.dependentCredits.schedule8812?.lines[27]).toBe(d(346));
  });

  it("satisfies Part II-B bounds, payroll-tax monotonicity, and <3-child non-regression across 2022-2026", () => {
    runProperty({
      name: "Schedule 8812 Part II-B laws",
      runs: 300,
      baseSeed: 0x8812_202b,
      generate: (rng) => {
        const wagesCents = rng.pick([0, d(1_500), d(2_500), d(4_000), d(15_000), rng.int(0, d(35_000))]);
        const ssWithheldCents = rng.int(0, Math.min(d(8_000), Math.max(d(500), Math.round(wagesCents * 0.062) + d(200))));
        const medicareWithheldCents = rng.int(0, Math.round(wagesCents * 0.0145));
        const extraSsCents = rng.int(0, d(1_000));
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(ROUNDING_MODES),
          wagesCents,
          ssWithheldCents,
          medicareWithheldCents,
          extraSsCents,
          scheduleCNetProfitCents: rng.pick([0, rng.int(0, d(8_000))]),
          children: rng.pick([1, 2, 3, 4, 5]),
        };
      },
      check: (tc) => {
        const buildDraft = (ssCents: number, children: number): TaxReturnInputDraft => ({
          taxYear: tc.taxYear,
          filingStatus: tc.filingStatus,
          roundingMode: tc.roundingMode,
          state: "none",
          w2s: [
            {
              id: "w2",
              employer: "Synthetic employer",
              owner: "primary",
              box1WagesCents: tc.wagesCents,
              box2FedWithheldCents: 0,
              box3SsWagesCents: tc.wagesCents,
              socialSecurityTaxWithheldCents: ssCents,
              box5MedicareWagesCents: tc.wagesCents,
              box6MedicareWithheldCents: tc.medicareWithheldCents,
            },
          ],
          scheduleCNetProfitCents: tc.scheduleCNetProfitCents,
          federalDependentCredits: makeCredits(children),
        });

        const res = calculateReturn(buildDraft(tc.ssWithheldCents, tc.children));
        expect(res.invariants).toEqual([]);
        expect(res.federal.dependentCredits.finding).toBeUndefined();
        const lines = res.federal.dependentCredits.schedule8812?.lines;
        if (!lines || lines[17] === undefined || lines[20] === undefined) return;

        const line16a = lines["16a"]!;
        const line16b = lines["16b"]!;
        const line17 = lines[17];
        const line20 = lines[20];
        const line27 = lines[27]!;

        expect(line27).toBeLessThanOrEqual(line16a);
        expect(line27).toBeLessThanOrEqual(line16b);
        expect(line27).toBeLessThanOrEqual(line17);
        expect(line27).toBeGreaterThanOrEqual(Math.min(line17, line20));

        if (tc.children < 3) {
          expect(lines[21]).toBeUndefined();
          expect(lines[22]).toBeUndefined();
          expect(lines[23]).toBeUndefined();
          expect(lines[24]).toBeUndefined();
          expect(lines[25]).toBeUndefined();
          expect(lines[26]).toBeUndefined();
          expect(line27).toBe(Math.min(line17, line20));
          return;
        }

        if (line20 < line17) {
          expect(lines[23]).toBe(lines[21]! + lines[22]!);
          expect(lines[25]).toBe(Math.max(0, lines[23]! - lines[24]!));
          expect(lines[26]).toBe(Math.max(line20, lines[25]!));
          expect(line27).toBe(Math.min(line17, lines[26]!));
          expect(line27).toBeGreaterThanOrEqual(line20);

          const higherPayroll = calculateReturn(buildDraft(tc.ssWithheldCents + tc.extraSsCents, tc.children));
          expect(higherPayroll.federal.additionalChildTaxCreditCents).toBeGreaterThanOrEqual(res.federal.additionalChildTaxCreditCents);
        } else {
          expect(lines[21]).toBeUndefined();
          expect(line27).toBe(line17);
        }
      },
    });
  });

  const template = (key: string) => `assets/forms/2025/${key}.pdf`;
  const templatesAvailable = ["f1040", "f1040s8", "f1040sb", "f1040sd", "f8949"].every((key) => existsSync(template(key)));

  it.skipIf(!templatesAvailable)("fills Schedule 8812 Part II-B lines 21-27 on the 2025 official PDF", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [
        {
          id: "w2-pdf",
          employer: "Synthetic employer",
          owner: "primary",
          box1WagesCents: d(3_000),
          box2FedWithheldCents: 0,
          box3SsWagesCents: d(3_000),
          socialSecurityTaxWithheldCents: d(186),
          box5MedicareWagesCents: d(3_000),
          box6MedicareWithheldCents: d(44),
        },
      ],
      federalDependentCredits: makeCredits(3),
    };
    const response = await app.request(
      "/api/export/pdf",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
      { LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => readFileSync(template(key)) },
    );
    expect(response.status).toBe(422);
    const blocked = (await response.json()) as { error: string; reasons: Array<{ code: string }> };
    expect(blocked.error).toBe("export_blocked_not_ready");
    expect(blocked.reasons.map((r) => r.code)).toContain("EARNED_INCOME_CREDIT_REVIEW");

    const parsed = TaxReturnInputSchema.parse(input);
    const filled = await fillOfficialIrsForms(parsed, calculateReturn(parsed), {
      f1040: readFileSync(template("f1040")),
      f1040sb: readFileSync(template("f1040sb")),
      f1040sd: readFileSync(template("f1040sd")),
      f8949: readFileSync(template("f8949")),
      f1040s8: readFileSync(template("f1040s8")),
    });
    const pdf = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const form = pdf.getForm();
    const s8 = (line: keyof typeof SCHEDULE_8812_FIELDS) => form.getTextField(`f1040s8.${SCHEDULE_8812_FIELDS[line]}`).getText();
    expect(form.getCheckBox("f1040s8.topmostSubform[0].Page2[0].c2_2[1]").isChecked()).toBe(true);
    expect(s8(20)).toBe("75");
    expect(s8(21)).toBe("230");
    expect(s8(22)).toBe("0");
    expect(s8(23)).toBe("230");
    expect(s8(24)).toBe("0");
    expect(s8(25)).toBe("230");
    expect(s8(26)).toBe("230");
    expect(s8(27)).toBe("230");
    expect(form.getTextField(`f1040.${FORM_1040_FIELDS.line28AdditionalChildTaxCredit}`).getText()).toBe("230");
  });
});
