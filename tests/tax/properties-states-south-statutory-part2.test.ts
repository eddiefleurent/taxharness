import { describe, expect, it } from "vitest";
import { d, FEDERAL_YEAR_TABLES } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { baseDraft, lineCents } from "../helpers/properties-states-south-statutory-helpers.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("South statutory fixes (AL, AR, MO, SC, LA, MS)", () => {
  it("AL: caps mixed explicit/estimated FICA at OASDI max and adds back 50% SE tax without Schedule A auto-deduction", () => {
    runProperty({
      name: "AL mixed FICA OASDI cap and SE tax add-back",
      runs: 60,
      baseSeed: 0x50_0008,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        w1Cents: rng.int(d(90_000), d(150_000)),
        w2Cents: rng.int(d(80_000), d(140_000)),
        seProfitCents: rng.int(d(15_000), d(50_000)),
      }),
      check: ({ taxYear, w1Cents, w2Cents, seProfitCents }) => {
        const oasdiCap = FEDERAL_YEAR_TABLES[taxYear].oasdiWageBaseCents;
        const explicitSs = Math.round(w1Cents * 0.062);
        const explicitMed = Math.round(w1Cents * 0.0145);
        const mixedJobs = calculateReturn(
          baseDraft("AL", taxYear, "single", w1Cents, {
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "A",
                box1WagesCents: w1Cents,
                box2FedWithheldCents: 0,
                socialSecurityTaxWithheldCents: explicitSs,
                box6MedicareWithheldCents: explicitMed,
                state: "AL",
                box17StateWithheldCents: 0,
              },
              {
                id: "w2",
                owner: "primary",
                employer: "B",
                box1WagesCents: w2Cents,
                box2FedWithheldCents: 0,
                state: "AL",
                box17StateWithheldCents: 0,
              },
            ],
          }),
        );
        const maxSsTax = Math.round(oasdiCap * 0.062);
        const expectedMed = explicitMed + Math.round(w2Cents * 0.0145) + (mixedJobs.federal.additionalMedicareTaxCents ?? 0);
        expect(lineCents(mixedJobs, "3")).toBe(maxSsTax + expectedMed);

        const seOnly = calculateReturn(baseDraft("AL", taxYear, "single", 0, { scheduleCNetProfitCents: seProfitCents }));
        expect(seOnly.state.warnings.some((w) => w.code === "AL_SCHEDULE_A_PRIOR_YEAR_SE_TAX")).toBe(true);
        expect(lineCents(seOnly, "3")).toBeLessThanOrEqual(d(3_000));
        expect(seOnly.state.taxableIncomeCents).toBeGreaterThanOrEqual(
          Math.max(
            0,
            seOnly.federal.agiCents +
              seOnly.federal.deductibleHalfSeTaxCents -
              lineCents(seOnly, "3") -
              lineCents(seOnly, "4") -
              lineCents(seOnly, "5"),
          ),
        );
      },
    });
  });

  it("AL/AR/MS: ignores raw itemizedDeductionsCents when scheduleA is absent", () => {
    runProperty({
      name: "AL/AR/MS itemized guard without scheduleA",
      runs: 40,
      baseSeed: 0x50_0009,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.int(d(40_000), d(100_000)),
        rawItemizedCents: rng.int(d(25_000), d(50_000)),
      }),
      check: ({ taxYear, filingStatus, wagesCents, rawItemizedCents }) => {
        for (const state of ["AL", "AR", "MS"] as const) {
          const plain = calculateReturn(baseDraft(state, taxYear, filingStatus, wagesCents));
          const withRawItemized = calculateReturn(
            baseDraft(state, taxYear, filingStatus, wagesCents, { itemizedDeductionsCents: rawItemizedCents }),
          );
          expect(lineCents(withRawItemized, "3")).toBe(lineCents(plain, "3"));
          if (state !== "AL") {
            expect(withRawItemized.state.taxableIncomeCents).toBe(plain.state.taxableIncomeCents);
          }
        }
      },
    });
  });

  it("MO WFTC & MS medical floor: enforces $4,400 cap, MFS exclusion, spouse warning, and federal AGI floor", () => {
    runProperty({
      name: "MO WFTC investment cap/MFS/warning and MS federal AGI medical floor",
      runs: 60,
      baseSeed: 0x50_000a,
      generate: (rng) => ({
        overLimitInterestCents: rng.int(d(4_401), d(6_000)),
        medicalCents: rng.int(d(5_000), d(15_000)),
        studentLoanCents: rng.int(d(1_000), d(2_500)),
      }),
      check: ({ overLimitInterestCents, medicalCents, studentLoanCents }) => {
        const wftcOk = calculateReturn(
          baseDraft("MO", 2025, "hoh", d(32_000), {
            earnedIncomeCredit: { qualifyingChildrenCount: 2 },
            form1099Ints: [
              {
                id: "i1",
                payer: "Bank",
                box1InterestCents: d(4_400),
                box3UsTreasuryInterestCents: 0,
                box4FedWithheldCents: 0,
                box8TaxExemptInterestCents: 0,
              },
            ],
          }),
        );
        expect(lineCents(wftcOk, "8")).toBeGreaterThan(0);

        const wftcDisqualified = calculateReturn(
          baseDraft("MO", 2025, "hoh", d(32_000), {
            earnedIncomeCredit: { qualifyingChildrenCount: 2 },
            form1099Ints: [
              {
                id: "i1",
                payer: "Bank",
                box1InterestCents: overLimitInterestCents,
                box3UsTreasuryInterestCents: 0,
                box4FedWithheldCents: 0,
                box8TaxExemptInterestCents: 0,
              },
            ],
          }),
        );
        expect(lineCents(wftcDisqualified, "8")).toBe(0);

        const mfsNoWftc = calculateReturn(
          baseDraft("MO", 2025, "mfs", d(25_000), {
            earnedIncomeCredit: { qualifyingChildrenCount: 1, mfsSeparatedSpouseException: true },
          }),
        );
        expect(mfsNoWftc.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
        expect(lineCents(mfsNoWftc, "8")).toBe(0);

        const mfjUnearned = calculateReturn(
          baseDraft("MO", 2025, "mfj", d(40_000), {
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "A",
                box1WagesCents: d(40_000),
                box2FedWithheldCents: 0,
                state: "MO",
                box17StateWithheldCents: 0,
              },
              {
                id: "w2",
                owner: "spouse",
                employer: "B",
                box1WagesCents: d(40_000),
                box2FedWithheldCents: 0,
                state: "MO",
                box17StateWithheldCents: 0,
              },
            ],
            form1099Ints: [
              {
                id: "i1",
                payer: "Bank",
                box1InterestCents: d(2_000),
                box3UsTreasuryInterestCents: 0,
                box4FedWithheldCents: 0,
                box8TaxExemptInterestCents: 0,
              },
            ],
          }),
        );
        expect(mfjUnearned.state.warnings.some((w) => w.code === "MO_COMBINED_SPOUSE_ESTIMATE")).toBe(true);

        const msMed = calculateReturn(
          baseDraft("MS", 2025, "single", d(50_000), {
            studentLoanInterest: { interestPaidCents: studentLoanCents },
            scheduleA: {
              medicalExpensesCents: medicalCents,
              stateAndLocalTaxesCents: 0,
              mortgageInterestCents: d(5_000),
              charitableCashCents: 0,
              charitableNonCashCents: 0,
              otherItemizedCents: 0,
            },
          }),
        );
        const expectedFloor = Math.round(msMed.federal.agiCents * 0.075);
        expect(lineCents(msMed, "3")).toBe(Math.max(0, medicalCents - expectedFloor) + d(5_000));
      },
    });
  });

  it("AR low-income table includes tax-exempt interest and MO WFTC includes passive income & warns on MFJ split", () => {
    runProperty({
      name: "AR tax-exempt interest & MO passive WFTC / MFJ split warning",
      runs: 60,
      baseSeed: 0x50_0005,
      generate: (rng) => ({
        exemptViaDiv: rng.bool(),
        extraExemptCents: rng.int(0, d(5_000)),
        passiveSource: rng.pick(["scheduleE", "passiveActivities", "miscRents", "miscRoyalties"] as const),
        passiveUnderLimitCents: rng.int(1, d(4_400)),
        passiveOverLimitCents: rng.int(d(4_401), d(15_000)),
        w1Cents: rng.int(d(30_000), d(80_000)),
        w2Cents: rng.int(d(30_000), d(80_000)),
      }),
      check: ({ exemptViaDiv, extraExemptCents, passiveSource, passiveUnderLimitCents, passiveOverLimitCents, w1Cents, w2Cents }) => {
        const arBase = calculateReturn(baseDraft("AR", 2025, "single", d(15_000)));
        expect(arBase.state.warnings.some((w) => w.code === "AR_LOW_INCOME_TABLE_ALL_SOURCES_REVIEW")).toBe(true);
        const exemptCents = d(10_000) + extraExemptCents;
        const arExtra: Partial<TaxReturnInputDraft> = exemptViaDiv
          ? {
              form1099Divs: [
                {
                  id: "d1",
                  payer: "Muni",
                  box1aOrdinaryDividendsCents: 0,
                  box1bQualifiedDividendsCents: 0,
                  box2aCapitalGainDistCents: 0,
                  box4FedWithheldCents: 0,
                  section199aDividendsCents: 0,
                  box7ForeignTaxPaidCents: 0,
                  exemptInterestDividendsCents: exemptCents,
                  box13SpecifiedPrivateActivityBondInterestCents: 0,
                  usTreasuryDividendCents: 0,
                  state: "AR",
                },
              ],
            }
          : {
              form1099Ints: [
                {
                  id: "i1",
                  payer: "Muni",
                  box1InterestCents: 0,
                  box3UsTreasuryInterestCents: 0,
                  box4FedWithheldCents: 0,
                  box8TaxExemptInterestCents: exemptCents,
                  state: "AR",
                },
              ],
            };
        const arWithExempt = calculateReturn(baseDraft("AR", 2025, "single", d(15_000), arExtra));
        expect(arWithExempt.federal.agiCents).toBe(d(15_000));
        expect(arWithExempt.state.totalTaxCents).toBeGreaterThan(arBase.state.totalTaxCents);
        expect(lineCents(arWithExempt, "7")).toBe(d(89));
        expect(arWithExempt.state.warnings.some((w) => w.code === "AR_LOW_INCOME_TABLE_ALL_SOURCES_REVIEW")).toBe(false);

        const passiveDraftExtra = (amountCents: number): Partial<TaxReturnInputDraft> =>
          passiveSource === "scheduleE"
            ? { scheduleEOrdinaryIncomeCents: amountCents }
            : passiveSource === "passiveActivities"
              ? { passiveActivities: [{ id: "p1", currentIncomeOrLossCents: amountCents, activeRentalParticipation: true }] }
              : passiveSource === "miscRents"
                ? {
                    form1099Miscs: [
                      {
                        id: "m1",
                        payer: "T",
                        box1RentsCents: amountCents,
                        box2RoyaltiesCents: 0,
                        box3OtherIncomeCents: 0,
                        box4FedWithheldCents: 0,
                        box8SubstitutePaymentsCents: 0,
                      },
                    ],
                  }
                : {
                    form1099Miscs: [
                      {
                        id: "m2",
                        payer: "P",
                        box1RentsCents: 0,
                        box2RoyaltiesCents: amountCents,
                        box3OtherIncomeCents: 0,
                        box4FedWithheldCents: 0,
                        box8SubstitutePaymentsCents: 0,
                      },
                    ],
                  };
        const moWithPassiveOk = calculateReturn(
          baseDraft("MO", 2025, "hoh", d(32_000), {
            earnedIncomeCredit: { qualifyingChildrenCount: 2 },
            ...passiveDraftExtra(passiveUnderLimitCents),
          }),
        );
        const wftcOkLine = moWithPassiveOk.state.lines.find((row) => row.line === "8");
        expect(wftcOkLine?.line).toBe("8");
        expect(wftcOkLine?.amountCents).toBeGreaterThan(0);

        const moWithPassive = calculateReturn(
          baseDraft("MO", 2025, "hoh", d(32_000), {
            earnedIncomeCredit: { qualifyingChildrenCount: 2 },
            ...passiveDraftExtra(passiveOverLimitCents),
          }),
        );
        expect(lineCents(moWithPassive, "8")).toBe(0);

        const moMfjExact = calculateReturn(
          baseDraft("MO", 2025, "mfj", w1Cents, {
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "A",
                box1WagesCents: w1Cents,
                box2FedWithheldCents: 0,
                state: "MO",
                box17StateWithheldCents: 0,
              },
              {
                id: "w2",
                owner: "spouse",
                employer: "B",
                box1WagesCents: w2Cents,
                box2FedWithheldCents: 0,
                state: "MO",
                box17StateWithheldCents: 0,
              },
            ],
          }),
        );
        expect(moMfjExact.federal.agiCents).toBe(w1Cents + w2Cents);
        expect(moMfjExact.state.warnings.some((w) => w.code === "MO_COMBINED_SPOUSE_ESTIMATE")).toBe(true);
      },
    });
  });
});
