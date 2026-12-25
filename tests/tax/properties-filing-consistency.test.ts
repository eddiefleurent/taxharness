import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const W2_BASE = {
  id: "w-1",
  owner: "primary" as const,
  employer: "Acme Corp",
  box1WagesCents: 8_000_000,
  box2FedWithheldCents: 1_000_000,
  box3SsWagesCents: 8_000_000,
  socialSecurityTaxWithheldCents: 496_000,
  box5MedicareWagesCents: 8_000_000,
  box6MedicareWithheldCents: 116_000,
};

describe("Group 1: ownership, dependency, and filing-status consistency", () => {
  it("excludes spouse k1s and scheduleK1s on non-joint returns and blocks readiness", () => {
    runProperty({
      name: "spouse K-1s excluded on single/hoh/mfs",
      runs: 24,
      baseSeed: 0x0c01_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "hoh", "mfs"] as const),
        k1IncomeCents: rng.int(100_000, 5_000_000),
        useDetailed: rng.bool(),
      }),
      check: ({ taxYear, filingStatus, k1IncomeCents, useDetailed }) => {
        const baseInput = {
          taxYear,
          filingStatus,
          roundingMode: "wholeDollar" as const,
          state: "CA" as const,
          federalDependentCredits: {
            dependents:
              filingStatus === "hoh" ? [{ name: "Kid", relationship: "child" as const, qualifyingChildUnder17: true, age: 10 }] : [],
          },
          w2s: [W2_BASE],
        };
        const withSpouseK1 = {
          ...baseInput,
          ...(useDetailed
            ? {
                scheduleK1s: [
                  {
                    id: "sk1-1",
                    entityName: "Spouse LP",
                    form: "1065" as const,
                    owner: "spouse" as const,
                    materialParticipation: true,
                    ordinaryBusinessCents: k1IncomeCents,
                    interestCents: 50_000,
                    netLongTermCapitalGainCents: 40_000,
                  },
                ],
              }
            : {
                k1s: [
                  {
                    id: "k1-1",
                    entityName: "Spouse LP",
                    entityType: "P" as const,
                    owner: "spouse" as const,
                    nonpassiveIncomeCents: k1IncomeCents,
                  },
                ],
              }),
        };
        const baseRes = calculateReturn(baseInput);
        const spouseRes = calculateReturn(withSpouseK1);
        expect(spouseRes.federal.totalTaxCents).toBe(baseRes.federal.totalTaxCents);
        expect(spouseRes.federal.agiCents).toBe(baseRes.federal.agiCents);
        expect(spouseRes.state.totalTaxCents).toBe(baseRes.state.totalTaxCents);
        expect(spouseRes.warnings.map((w) => w.code)).toContain("SPOUSE_INCOME_ON_NON_JOINT_RETURN");
        expect(filingReadiness(withSpouseK1, spouseRes).status).toBe("draft");
        expect(filingReadiness(withSpouseK1, spouseRes).reasons.map((r) => r.code)).toContain("SPOUSE_INCOME_ON_NON_JOINT_RETURN");
      },
    });
  });

  it("keeps primary K-1s on non-joint returns and spouse K-1s on MFJ returns ready with zero warnings", () => {
    const mfjInput = {
      taxYear: 2025 as const,
      filingStatus: "mfj" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      w2s: [W2_BASE],
      scheduleK1s: [
        {
          id: "sk1-mfj",
          entityName: "Spouse LP",
          form: "1065" as const,
          owner: "spouse" as const,
          materialParticipation: true,
          ordinaryBusinessCents: 2_000_000,
        },
      ],
    };
    const mfjRes = calculateReturn(mfjInput);
    expect(mfjRes.warnings).toEqual([]);
    expect(filingReadiness(mfjInput, mfjRes).status).toBe("ready");
    expect(mfjRes.federal.scheduleEOrdinaryIncomeCents).toBe(2_000_000);
  });

  it("disallows Form 8962 PTC and avoids dependent APTC repayment when primaryClaimable is true", () => {
    runProperty({
      name: "primaryClaimable gets 0 PTC on Form 8962",
      runs: 24,
      baseSeed: 0x0c02_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        premiumCents: rng.int(400_000, 900_000),
        aptcCents: rng.bool() ? 0 : rng.int(100_000, 500_000),
      }),
      check: ({ taxYear, premiumCents, aptcCents }) => {
        const input = {
          taxYear,
          filingStatus: "single" as const,
          roundingMode: "wholeDollar" as const,
          state: "none" as const,
          federalDependentCredits: { dependents: [] },
          primaryClaimable: true,
          w2s: [
            {
              ...W2_BASE,
              box1WagesCents: 2_500_000,
              box3SsWagesCents: 2_500_000,
              socialSecurityTaxWithheldCents: 155_000,
              box5MedicareWagesCents: 2_500_000,
              box6MedicareWithheldCents: 36_250,
            },
          ],
          form8962: { familySize: 1, annual: { enrollmentPremiumsCents: premiumCents, slcspCents: premiumCents, aptcCents } },
        };
        const res = calculateReturn(input);
        expect(res.federal.netPremiumTaxCreditCents).toBe(0);
        expect(res.federal.excessAptcRepaymentCents).toBe(0);
        expect(res.warnings.map((w) => w.code)).toContain("FORM_8962_CLAIMABLE_DEPENDENT");
      },
    });

    const eligibleInput = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          ...W2_BASE,
          box1WagesCents: 2_500_000,
          box3SsWagesCents: 2_500_000,
          socialSecurityTaxWithheldCents: 155_000,
          box5MedicareWagesCents: 2_500_000,
          box6MedicareWithheldCents: 36_250,
        },
      ],
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 0 } },
    };
    const eligibleRes = calculateReturn(eligibleInput);
    expect(eligibleRes.federal.netPremiumTaxCreditCents).toBeGreaterThan(0);
    expect(eligibleRes.warnings).toEqual([]);
    expect(filingReadiness(eligibleInput, eligibleRes).status).toBe("ready");
  });

  it("requires confirmation for HOH with no dependent or qualifying person and clears via reviewedWarnings", () => {
    const hohEmpty = {
      taxYear: 2025 as const,
      filingStatus: "hoh" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      w2s: [W2_BASE],
    };
    const res = calculateReturn(hohEmpty);
    expect(res.warnings.map((w) => w.code)).toContain("HOH_NO_QUALIFYING_PERSON");
    const draft = filingReadiness(hohEmpty, res);
    expect(draft.status).toBe("draft");
    expect(draft.reasons.find((r) => r.code === "HOH_NO_QUALIFYING_PERSON")?.confirmable).toBe(true);

    const confirmed = { ...hohEmpty, reviewedWarnings: ["HOH_NO_QUALIFYING_PERSON"] };
    expect(filingReadiness(confirmed, calculateReturn(confirmed)).status).toBe("ready");

    const hohWithDep = {
      ...hohEmpty,
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [
          {
            name: "Child",
            relationship: "child" as const,
            tin: "work_ssn" as const,
            meetsCitizenshipRequirement: true,
            qualifyingChildUnder17: true,
            age: 8,
          },
        ],
      },
    };
    const depRes = calculateReturn(hohWithDep);
    expect(depRes.warnings.map((w) => w.code)).not.toContain("HOH_NO_QUALIFYING_PERSON");
    expect(filingReadiness(hohWithDep, depRes).status).toBe("ready");
  });

  it("blocks MFS only when mfsLivedApartAllYear is explicitly false and scheduleEMfsLivedApartAllYear is true", () => {
    const conflict = {
      taxYear: 2025 as const,
      filingStatus: "mfs" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      spouseItemizes: false,
      mfsLivedApartAllYear: false,
      scheduleEOrdinaryIncomeCents: -1_000_000,
      scheduleEMfsLivedApartAllYear: true,
      w2s: [W2_BASE],
    };
    const conflictRes = calculateReturn(conflict);
    expect(conflictRes.warnings.map((w) => w.code)).toContain("MFS_LIVED_APART_CONFLICT");
    expect(filingReadiness(conflict, conflictRes).status).toBe("draft");

    const omittedTopFlag = { ...conflict, mfsLivedApartAllYear: undefined };
    const omittedRes = calculateReturn(omittedTopFlag);
    expect(omittedRes.warnings.map((w) => w.code)).not.toContain("MFS_LIVED_APART_CONFLICT");
    expect(filingReadiness(omittedTopFlag, omittedRes).status).toBe("ready");

    const agreeing = { ...conflict, mfsLivedApartAllYear: true };
    const agreeingRes = calculateReturn(agreeing);
    expect(agreeingRes.warnings.map((w) => w.code)).not.toContain("MFS_LIVED_APART_CONFLICT");
    expect(filingReadiness(agreeing, agreeingRes).status).toBe("ready");
  });

  it("blocks simultaneous full-year NYC and Yonkers residency while allowing single-city residency", () => {
    const bothCities = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "NY" as const,
      federalDependentCredits: { dependents: [] },
      w2s: [W2_BASE],
      nyLocalResidency: { nycFullYearResident: true, yonkersFullYearResident: true },
    };
    const bothRes = calculateReturn(bothCities);
    expect(bothRes.warnings.map((w) => w.code)).toContain("NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY");
    expect(filingReadiness(bothCities, bothRes).status).toBe("draft");

    const nycOnly = { ...bothCities, nyLocalResidency: { nycFullYearResident: true, yonkersFullYearResident: false } };
    const nycRes = calculateReturn(nycOnly);
    expect(nycRes.warnings.map((w) => w.code)).not.toContain("NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY");
    expect(filingReadiness(nycOnly, nycRes).status).toBe("ready");
  });
});
