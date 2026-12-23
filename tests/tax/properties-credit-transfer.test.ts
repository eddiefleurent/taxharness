import { expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

it("reconciles education credit transfer rows and marks incomplete credit packets as drafts", () => {
  runProperty({
    name: "education transfer reconciliation",
    runs: 80,
    baseSeed: 0x8863,
    generate: (rng) => ({ wages: rng.cents(20_000, 80_000), expenses: rng.cents(0, 10_000) }),
    check: ({ wages, expenses }) => {
      const input = {
        taxYear: 2025 as const,
        roundingMode: "wholeDollar" as const,
        filingStatus: "single" as const,
        state: "none" as const,
        w2s: [{ id: "w", owner: "primary" as const, employer: "Example", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        form8863: { students: [{ id: "s", creditType: "aotc" as const, qualifiedExpensesCents: expenses }] },
      };
      const result = calculateReturn(input);
      const rows = buildFilingTransferSheet(result);
      expect(rows.find((r) => r.form === "Form 1040" && r.line === "20")?.amountCents).toBe(
        result.federal.educationNonrefundableCreditCents,
      );
      expect(rows.find((r) => r.form === "Form 1040" && r.line === "29")?.amountCents).toBe(result.federal.educationRefundableCreditCents);
      const reasons = filingReadiness(input, result).reasons.map((r) => r.code);
      if (expenses > 0) {
        expect(reasons).toContain("FORM_8863_DETAILS_INCOMPLETE");
      } else {
        expect(reasons).not.toContain("FORM_8863_DETAILS_INCOMPLETE");
      }
      const withoutCredit = { ...input, form8863: undefined };
      expect(filingReadiness(withoutCredit, calculateReturn(withoutCredit)).reasons.map((r) => r.code)).not.toContain(
        "FORM_8863_DETAILS_INCOMPLETE",
      );
    },
  });
});

it("reconciles credit payments across filing statuses and premium outcomes", () => {
  runProperty({
    name: "credit payment transfers",
    runs: 100,
    baseSeed: 0x8962,
    generate: (rng) => ({ wages: rng.cents(20_000, 100_000), aptc: rng.cents(0, 12_000), llc: rng.bool(), mfs: rng.bool() }),
    check: ({ wages, aptc, llc, mfs }) => {
      const input = {
        taxYear: 2025 as const,
        roundingMode: "wholeDollar" as const,
        filingStatus: mfs ? ("mfs" as const) : ("single" as const),
        state: "none" as const,
        w2s: [{ id: "w", owner: "primary" as const, employer: "E", box1WagesCents: wages, box2FedWithheldCents: 100_000 }],
        earnedIncomeCredit: { qualifyingChildrenCount: 0 },
        form8863: { students: [{ id: "s", creditType: llc ? ("llc" as const) : ("aotc" as const), qualifiedExpensesCents: 400_000 }] },
        form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: aptc } },
      };
      const f = calculateReturn(input).federal;
      const rows = buildFilingTransferSheet(calculateReturn(input));
      const line = (id: string) => rows.find((r) => r.form === "Form 1040" && r.line === id)?.amountCents ?? 0;
      expect(line("20")).toBe(
        f.foreignTaxCreditCents + f.childAndDependentCareCreditCents + f.priorYearAmtCreditUsedCents + f.educationNonrefundableCreditCents,
      );
      expect(line("31")).toBe(f.netPremiumTaxCreditCents + f.excessSocialSecurityCreditCents);
      expect(line("32")).toBe(line("27a") + line("28") + line("29") + line("31"));
      expect(line("33")).toBe(line("25d") + line("26") + line("32"));
    },
  });
});

it("property: targeted credit readiness fences only incomplete or Part IV/V credit returns", () => {
  const fullStudent = (name: string, ssn: string, llc: boolean) => ({
    name,
    ssn,
    institution: "State University",
    address: "100 Campus Way",
    ein: "12-3456789",
    noSecondInstitution: true,
    received1098T: true,
    prior1098TBox7: false,
    fourPriorYears: llc,
    halfTime: true,
    completedFourYears: false,
    felony: false,
  });
  const fullChild = (index: number) => ({
    tin: "work_ssn" as const,
    qualifyingChildUnder17: true,
    meetsCitizenshipRequirement: true,
    eicDetails: {
      qualifyingForEic: true,
      firstName: `Child${index}`,
      lastName: "Tester",
      ssn: `900-11-220${index}`,
      birthYear: 2016,
      relationship: "Daughter",
      monthsInUs: 12,
      youngerChild: true,
    },
  });
  runProperty({
    name: "targeted credit readiness",
    runs: 80,
    baseSeed: 0x8863_8962,
    generate: (rng) => ({
      wages: rng.cents(10_000, 35_000),
      eicChildren: rng.int(0, 3),
      eicComplete: rng.bool(),
      studentCount: rng.int(1, 3),
      studentsComplete: rng.bool(),
      ptcMode: rng.pick(["annual", "monthly", "missing", "part4", "part5"] as const),
    }),
    check: ({ wages, eicChildren, eicComplete, studentCount, studentsComplete, ptcMode }) => {
      const students = Array.from({ length: studentCount }, (_, i) => {
        const llc = i > 0;
        return {
          id: `s-${i}`,
          creditType: llc ? ("llc" as const) : ("aotc" as const),
          qualifiedExpensesCents: 400_000,
          meetsAotcEligibility: true,
          details:
            studentsComplete || i !== studentCount - 1
              ? fullStudent(`Student ${i + 1}`, `900-22-330${i}`, llc)
              : { ...fullStudent(`Student ${i + 1}`, `900-22-330${i}`, llc), institution: "" },
        };
      });
      const dependents = Array.from({ length: eicChildren }, (_, i) => {
        const base = fullChild(i);
        return eicComplete || i !== eicChildren - 1 ? base : { ...base, eicDetails: { ...base.eicDetails, relationship: "" } };
      });
      const period = { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 200_000 };
      const form8962 =
        ptcMode === "annual"
          ? { familySize: 1 + eicChildren, annual: period }
          : ptcMode === "monthly"
            ? { familySize: 1 + eicChildren, months: Array.from({ length: 12 }, () => period) }
            : ptcMode === "missing"
              ? { familySize: 1 + eicChildren }
              : ptcMode === "part4"
                ? { familySize: 1 + eicChildren, annual: period, sharedPolicyAllocation: true }
                : { familySize: 1 + eicChildren, annual: period, alternativeMarriageCalculation: true };
      const input = {
        taxYear: 2025 as const,
        roundingMode: "wholeDollar" as const,
        filingStatus: "single" as const,
        state: "none" as const,
        w2s: [{ id: "w", owner: "primary" as const, employer: "Example", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        earnedIncomeCredit: { qualifyingChildrenCount: eicChildren },
        federalDependentCredits: { primaryTin: "work_ssn" as const, specialSituations: false, dependents },
        form8863: { students },
        form8962,
      };
      const result = calculateReturn(input);
      const readiness = filingReadiness(input, result);
      const codes = readiness.reasons.map((r) => r.code);
      expect(codes.includes("FORM_8863_DETAILS_INCOMPLETE")).toBe(!studentsComplete);
      expect(codes.includes("FORM_8962_DETAILS_INCOMPLETE")).toBe(ptcMode === "missing");
      expect(codes.includes("FORM_8962_PART_IV_V_UNSUPPORTED")).toBe(ptcMode === "part4" || ptcMode === "part5");
      const expectsEicFence = result.federal.earnedIncomeCreditCents > 0 && eicChildren > 0 && !eicComplete;
      expect(codes.includes("SCHEDULE_EIC_CHILD_DETAILS_INCOMPLETE")).toBe(expectsEicFence);
      const anyFence = !studentsComplete || ptcMode === "missing" || ptcMode === "part4" || ptcMode === "part5" || expectsEicFence;
      expect(readiness.status).toBe(anyFence ? "draft" : "ready");
    },
  });
});
