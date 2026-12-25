import { calculateForm2441, computeForm2441RatePercent } from "../../src/tax/core/form-2441.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { disabilityPensionEarnedIncomeCents, disabilityPensionReview } from "../../src/tax/disability-retirement.ts";
import { basketVintages } from "../../src/tax/form-1116-vintages.ts";
import { mergeForm8863 } from "../../src/tax/form-8863-merge.ts";
import { allocateForm8949Lots, partitionForm8949 } from "../../src/tax/form-8949-allocation.ts";
import { form8949Box } from "../../src/tax/form-8949-boxes.ts";
import { nonJointSpouseWarnings } from "../../src/tax/non-joint-spouse-guards.ts";
import { expectEq } from "./bun_sync_runner_wave1_helpers.js";

export function runWave1FormChecks(input, { math, p2025s, p2025mfj, p2025mfs }) {
  // Batch B: core/form-2441.ts
  if ((input.extraForms?.form2441?.length ?? 0) > 0) {
    const cfg2025 = p2025s.federal.form2441.single;
    expectEq(computeForm2441RatePercent(1_500_000, cfg2025), 35, "f2441 rate at exact 15k");
    expectEq(computeForm2441RatePercent(1_500_001, cfg2025), 34, "f2441 rate at 15k+1cent");
    expectEq(computeForm2441RatePercent(1_700_000, cfg2025), 34, "f2441 rate at exact step boundary 17k");
    const seZero = { seEarnings: { primary: { profitCents: 0, deductibleHalfSeTaxCents: 0 }, spouse: { profitCents: 0, deductibleHalfSeTaxCents: 0 } }, agiCents: 2_000_000, taxAfterForeignCreditCents: 500_000 };

    // Fallback qualifying persons: age < 13 (12 vs 13), birthYear, disabled, eicDetails.disabled, unconfirmed age, spouseIncapableOfSelfCare
    const fb1 = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [
          { id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 },
          { id: "s", employer: "E", owner: "spouse", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 },
        ],
        dependentCareExpensesCents: 500_000,
        spouseIncapableOfSelfCare: true,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          specialSituations: false,
          dependents: [
            { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 12 },
            { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 13 },
            { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn", isDisabled: true, age: 20 },
            { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn", eicDetails: { disabled: true }, age: 25 },
            { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", eicDetails: { birthYear: 2015 } },
            { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          ],
        },
      }),
      p2025mfj,
      seZero,
      math,
    );
    expectEq(fb1.result.qualifyingPersons, 5, "f2441 fallback count (age12 + disabled + eicDisabled + birthYear2015 + spouse)");
    expectEq(fb1.warnings.some((w) => w.code === "FORM_2441_QUALIFYING_PERSON_AGE_UNCONFIRMED"), true, "f2441 unconfirmed age warn");

    // Fallback single ignores spouseIncapableOfSelfCare; no qualifying persons warning; 0 expenses + 1-cent employer benefits
    const fbSingle = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 100_000, box2FedWithheldCents: 0, box10DependentCareBenefitsCents: 1 }],
        dependentCareExpensesCents: 0,
        spouseIncapableOfSelfCare: true,
      }),
      p2025s,
      seZero,
      math,
    );
    expectEq(fbSingle.result.qualifyingPersons, 0, "f2441 single ignores spouseIncapableOfSelfCare");
    expectEq(fbSingle.warnings.some((w) => w.code === "FORM_2441_NO_QUALIFYING_PERSONS"), true, "f2441 no qual persons warn");
    expectEq(fbSingle.warnings.some((w) => w.code === "FORM_2441_TAXABLE_EMPLOYER_BENEFITS"), true, "f2441 1-cent taxable benefits warn");

    // 1-cent expenses, MFS ineligible warning vs 0 expenses MFS no warning, negative taxAfterForeignCreditCents, negative SE clamped
    const f2441Mfs = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfs",
        roundingMode: "cents",
        dependentCareExpensesCents: 1,
        dependentCareQualifyingPersons: 1,
      }),
      p2025mfs,
      { ...seZero, seEarnings: { primary: { profitCents: 0, deductibleHalfSeTaxCents: 100 }, spouse: { profitCents: 0, deductibleHalfSeTaxCents: 0 } }, taxAfterForeignCreditCents: -50 },
      math,
    );
    expectEq(f2441Mfs.warnings.some((w) => w.code === "FORM_2441_MFS_INELIGIBLE"), true, "f2441 MFS 1-cent warn");
    expectEq(f2441Mfs.result.primaryEarnedIncomeCents, 0, "f2441 negative ownerActual clamped at 0");
    expectEq(f2441Mfs.result.creditCents, 0, "f2441 negative taxAfterForeignCredit clamped at 0");

    const f2441MfsZeroExp = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfs",
        roundingMode: "cents",
        dependentCareExpensesCents: 0,
        employerDependentCareBenefitsCents: 100,
        dependentCareQualifyingPersons: 1,
      }),
      p2025mfs,
      seZero,
      math,
    );
    expectEq(f2441MfsZeroExp.warnings.some((w) => w.code === "FORM_2441_MFS_INELIGIBLE"), false, "f2441 MFS 0-exp no warn");

    // Overlap deemed months: spouseWithoutOverlap tie-break & overlap=0 (6+6=12) & qualifyingPersons=1 deemedOne
    const f2441Overlap = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [
          { id: "p", employer: "E", owner: "primary", box1WagesCents: 0, box2FedWithheldCents: 0 },
          { id: "s", employer: "E", owner: "spouse", box1WagesCents: 500_000, box2FedWithheldCents: 0 },
        ],
        dependentCareExpensesCents: 500_000,
        dependentCareQualifyingPersons: 1,
        dependentCarePrimaryStudentOrDisabledMonths: 8,
        dependentCareSpouseStudentOrDisabledMonths: 5,
      }),
      p2025mfj,
      seZero,
      math,
    );
    expectEq(f2441Overlap.result.earnedIncomeLimitCents, 200_000, "f2441 overlap keeps spouse actual=500k and primary deemed=200k");
    expectEq(f2441Overlap.warnings.some((w) => w.code === "FORM_2441_OVERLAPPING_DEEMED_MONTHS"), true, "f2441 overlap=1 warn");

    const f2441NoOverlap = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        dependentCareExpensesCents: 100_000,
        dependentCareQualifyingPersons: 1,
        dependentCarePrimaryStudentOrDisabledMonths: 6,
        dependentCareSpouseStudentOrDisabledMonths: 6,
      }),
      p2025mfj,
      seZero,
      math,
    );
    expectEq(f2441NoOverlap.warnings.some((w) => w.code === "FORM_2441_OVERLAPPING_DEEMED_MONTHS"), false, "f2441 overlap=0 no warn");

    // Excluded employer benefits reduces eligibleExpenses (kills qualifyingExpensesCents - excluded -> +)
    const f2441ExclSub = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, box10DependentCareBenefitsCents: 100_000 }],
        dependentCareExpensesCents: 200_000,
        dependentCareQualifyingPersons: 1,
      }),
      p2025s,
      seZero,
      math,
    );
    expectEq(f2441ExclSub.result.eligibleExpensesCents, 100_000, "f2441 eligibleExpenses subtracts excluded benefits");
    expectEq(f2441ExclSub.warnings.some((w) => w.code === "FORM_2441_TAXABLE_EMPLOYER_BENEFITS"), false, "f2441 0 taxable benefits no warn");

    // 0 qualifying persons (no explicit count, no dependents) with employer benefits + student months + 0 tax limit
    const f2441ZeroQp = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 0, box2FedWithheldCents: 0, box10DependentCareBenefitsCents: 100_000 }],
        dependentCareExpensesCents: 100_000,
        dependentCarePrimaryStudentOrDisabledMonths: 3,
      }),
      p2025s,
      { ...seZero, taxAfterForeignCreditCents: 0 },
      math,
    );
    expectEq(f2441ZeroQp.result.qualifyingPersons, 0, "f2441 fallback 0 qualifying persons");
    expectEq(f2441ZeroQp.result.primaryEarnedIncomeCents, 0, "f2441 0 qp deemedMonthly=0");
    const f2441ZeroQpWages = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, box10DependentCareBenefitsCents: 100_000 }],
        dependentCareExpensesCents: 100_000,
      }),
      p2025s,
      seZero,
      math,
    );
    expectEq(f2441ZeroQpWages.result.excludedEmployerBenefitsCents, 0, "f2441 0 qp with wages excludes 0 benefits");
    // Unconfirmed dependent age (age === undefined vs defined >= 13)
    const f2441ConfAge = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
        dependentCareExpensesCents: 100_000,
        federalDependentCredits: { dependents: [{ name: "Older", age: 14, isDisabled: false }] },
      }),
      p2025s,
      { ...seZero, taxAfterForeignCreditCents: 0 },
      math,
    );
    expectEq(f2441ConfAge.warnings.some((w) => w.code === "FORM_2441_QUALIFYING_PERSON_AGE_UNCONFIRMED"), false, "f2441 age=14 confirmed no warn");
    const f2441ZeroTax = calculateForm2441(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "p", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
        dependentCareExpensesCents: 100_000,
        dependentCareQualifyingPersons: 1,
      }),
      p2025s,
      { ...seZero, taxAfterForeignCreditCents: 0 },
      math,
    );
    expectEq(f2441ZeroTax.result.creditCents, 0, "f2441 zero tax limit -> 0 credit");
  }

  // Batch B: form-8863-merge.ts
  if ((input.extraForms?.form8863Merge?.length ?? 0) > 0) {
    const mkS = (id, exp) => ({ id, creditType: "aotc", qualifiedExpensesCents: exp });
    const base20 = { students: Array.from({ length: 20 }, (_, i) => mkS(`s-${i}`, (i + 1) * 100)) };
    let overflowMsg = "";
    const same20 = mergeForm8863(base20, { students: [mkS("s-new", 99_999)] }, (m) => { overflowMsg = m; });
    expectEq(same20, base20, "f8863Merge base.length===20 returns base");
    expectEq(overflowMsg.length > 0, true, "f8863Merge overflow callback invoked at 21");
    let noOverflow = false;
    const base19 = { students: Array.from({ length: 19 }, (_, i) => mkS(`s-${i}`, (i + 1) * 100)) };
    const exact20 = mergeForm8863(base19, { students: [mkS("s-19", 99_999)] }, () => { noOverflow = true; });
    expectEq(noOverflow, false, "f8863Merge exact 20 no overflow");
    expectEq(exact20.students.length, 20, "f8863Merge exact 20 length");
    const dupId = mergeForm8863(
      { students: [mkS("1098t-2", 100), mkS("s-0", 200)] },
      { students: [mkS("s-0", 300), mkS("s-ok", 400)] },
    );
    expectEq(dupId.students[2].id, "1098t-3", "f8863Merge nextId increments by 1 on collision");
    expectEq(dupId.students[3].id, "s-ok", "f8863Merge keeps non-colliding id");
  }

  // Batch B: disability-retirement.ts
  if ((input.extraForms?.disabilityRetirement?.length ?? 0) > 0) {
    expectEq(
      disabilityPensionReview({
        taxYear: 2025,
        filingStatus: "single",
        form1099Rs: [{ id: "r1", payer: "P", owner: "spouse", box1GrossDistributionCents: 100, box7DistributionCode: "3" }],
      }),
      undefined,
      "disabilityReview single ignores spouse",
    );
    expectEq(
      disabilityPensionReview({
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        form1099Rs: [{ id: "r1", payer: "P", owner: "spouse", box1GrossDistributionCents: 100, box7DistributionCode: "3" }],
      }),
      undefined,
      "disabilityReview QSS ignores spouse",
    );
    expectEq(
      disabilityPensionReview({
        taxYear: 2025,
        filingStatus: "single",
        form1099Rs: [{ id: "r1", payer: "P", owner: "primary", box1GrossDistributionCents: 0, box7DistributionCode: "3" }],
      }),
      undefined,
      "disabilityReview 0 gross no warning",
    );
    expectEq(
      disabilityPensionReview({
        taxYear: 2025,
        filingStatus: "single",
        form1099Rs: [{ id: "r1", payer: "P", owner: "primary", box1GrossDistributionCents: 1, box7DistributionCode: "3" }],
      })?.code,
      "DISABILITY_PENSION_REVIEW",
      "disabilityReview 1-cent gross warns",
    );
    expectEq(
      disabilityPensionEarnedIncomeCents(
        { form1099Rs: [{ id: "r1", payer: "P", owner: "primary", box1GrossDistributionCents: 100, box2aTaxableAmountCents: 100, box7DistributionCode: "3", disabilityBeforeMinimumRetirementAge: true }] },
        p2025s,
        math,
      ),
      100,
      "disabilityEarnedIncome primary",
    );
  }

  // Batch B: form-8949-allocation.ts & form-8949-boxes.ts
  if ((input.extraForms?.form8949Allocation?.length ?? 0) > 0) {
    const mkLot = (i, overrides = {}) => ({
      id: `l-${i}`,
      source: "1099-b",
      broker: "B",
      description: "D",
      term: "short",
      covered: true,
      reportedOn1099B: true,
      proceedsCents: 100,
      costBasisCents: 50,
      washSaleDisallowedCents: 0,
      ...overrides,
    });
    // All 12 boxes A-L
    const boxCases = [
      [{ source: "1099-b", reportedOn1099B: true, covered: true, term: "short" }, "A"],
      [{ source: "1099-b", reportedOn1099B: true, covered: false, term: "short" }, "B"],
      [{ source: "1099-b", reportedOn1099B: false, covered: false, term: "short" }, "C"],
      [{ source: "1099-b", reportedOn1099B: true, covered: true, term: "long" }, "D"],
      [{ source: "1099-b", reportedOn1099B: true, covered: false, term: "long" }, "E"],
      [{ source: "1099-b", reportedOn1099B: false, covered: false, term: "long" }, "F"],
      [{ source: "crypto", reportedOn1099B: true, covered: true, term: "short" }, "G"],
      [{ source: "crypto", reportedOn1099B: true, covered: false, term: "short" }, "H"],
      [{ source: "crypto", reportedOn1099B: false, covered: false, term: "short" }, "I"],
      [{ source: "crypto", reportedOn1099B: true, covered: true, term: "long" }, "J"],
      [{ source: "crypto", reportedOn1099B: true, covered: false, term: "long" }, "K"],
      [{ source: "crypto", reportedOn1099B: false, covered: false, term: "long" }, "L"],
    ];
    for (const [ov, expectedBox] of boxCases) {
      expectEq(form8949Box(mkLot(0, ov)), expectedBox, `form8949Box ${expectedBox}`);
    }
    expectEq(allocateForm8949Lots([mkLot(0)], "cents").length, 1, "alloc8949 single lot");
    const p11 = partitionForm8949(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", capitalLots: Array.from({ length: 11 }, (_, i) => mkLot(i)) }),
      "cents",
    );
    expectEq(p11.overflow.length, 0, "partition8949 11 rows no overflow");
    expectEq(p11.short.length, 1, "partition8949 11 rows 1 page");
    expectEq(p11.short[0].entries.length, 11, "partition8949 11 rows all on page 1");
    const p12 = partitionForm8949(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", capitalLots: Array.from({ length: 12 }, (_, i) => mkLot(i)) }),
      "cents",
    );
    expectEq(p12.overflow.length, 1, "partition8949 12 rows overflows");
    expectEq(p12.short.length, 2, "partition8949 12 rows 2 pages");
    expectEq(p12.short[0].entries.length, 11, "partition8949 page 1 has 11");
    expectEq(p12.short[1].entries.length, 1, "partition8949 page 2 has 1");
  }

  // Batch B: form-1116-vintages.ts
  if ((input.extraForms?.form1116Baskets?.length ?? 0) > 0) {
    const vInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      foreignTaxCreditVintages: [
        { basket: "passive", taxYear: 2014, amountCents: 100 },
        { basket: "passive", taxYear: 2020, amountCents: 300 },
        { basket: "passive", taxYear: 2015, amountCents: 200 },
        { basket: "passive", taxYear: 2020, amountCents: 100 },
        { basket: "passive", taxYear: 2024, amountCents: 0 },
        { basket: "general", taxYear: 2023, amountCents: 500 },
      ],
    });
    expectEq(basketVintages(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", foreignTaxCreditVintages: [] }), "passive", 1), undefined, "vintages empty + scalar=1");
    expectEq(basketVintages(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", foreignTaxCreditVintages: [] }), "passive", 0)?.priorCents, 0, "vintages empty + scalar=0");
    const ledger = basketVintages(vInput, "passive", 0);
    expectEq(ledger.priorCents, 600, "vintages active prior (2015=200 + 2020=400)");
    expectEq(ledger.expiredCents, 100, "vintages expired (2014=100)");
    const res1 = { allowedCreditCents: 350, foreignTaxPaidCents: 100 };
    const w1 = [];
    ledger.settle(res1, w1);
    expectEq(res1.vintages.appliedCarryforwardCents, 250, "vintages applied=250");
    expectEq(res1.vintages.currentExcessCents, 0, "vintages currentExcess=0");
    expectEq(res1.vintages.remainingVintages.length, 1, "vintages 2015 exhausted, 2020 remaining (and 0-cent 2024 excluded)");
    expectEq(res1.vintages.remainingVintages[0].taxYear, 2020, "vintages FIFO consumes 2015 before 2020");
    expectEq(res1.vintages.remainingVintages[0].amountCents, 350, "vintages 2020 remaining=350");
    expectEq(w1.length, 1, "vintages expired warning");

    const vInput2 = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      foreignTaxCreditVintages: [
        { basket: "passive", taxYear: 2014, amountCents: 0 },
        { basket: "passive", taxYear: 2024, amountCents: 1 },
      ],
    });
    const ledger2 = basketVintages(vInput2, "passive", 0);
    expectEq(ledger2.priorCents, 1, "vintages 1-cent active");
    const res2 = { allowedCreditCents: 50, foreignTaxPaidCents: 100 };
    const w2 = [];
    ledger2.settle(res2, w2);
    expectEq(res2.vintages.expiredVintages.length, 0, "vintages 0-cent expired excluded");
    expectEq(res2.vintages.appliedCarryforwardCents, 0, "vintages excess applied=0");
    expectEq(res2.vintages.currentExcessCents, 50, "vintages excess=50");
    expectEq(res2.vintages.remainingVintages.length, 2, "vintages keeps prior + appends current");
    expectEq(w2.length, 0, "vintages no expired warning");
  }

  if ((input.extraForms?.nonJointSpouse?.length ?? 0) > 0) {
    for (const c of input.extraForms.nonJointSpouse) {
      const entry = {
        taxYear: 2025,
        filingStatus: "single",
        qualifyingSurvivingSpouse: false,
        w2s: [],
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: 0,
        spouseScheduleCNetProfitCents: 0,
        scheduleCBusinesses: [],
        form1099Ints: [],
        form1099Divs: [],
        form1099Necs: [],
        form1099Miscs: [],
        form1099Gs: [],
        form1099Ks: [],
        formW2Gs: [],
        ssa1099s: [],
        capitalLots: [],
        k1s: [],
        scheduleK1s: [],
        ...c.input,
      };
      const warnings = nonJointSpouseWarnings(entry, c.excludedW2Count);
      if (c.expected === null) {
        expectEq(warnings.length, 0, `nonJointSpouse ${c.name} clean`);
        continue;
      }
      expectEq(warnings.length, 1, `nonJointSpouse ${c.name} warning count`);
      const warning = warnings[0];
      expectEq(warning.code, "SPOUSE_INCOME_ON_NON_JOINT_RETURN", `nonJointSpouse ${c.name} code`);
      expectEq(JSON.stringify(warning.target), JSON.stringify(c.expected.target), `nonJointSpouse ${c.name} target`);
      const summary = c.expected.categories.map(([label, count]) => `${label} (${count})`).join(", ");
      const message = `Excluded spouse income on this non-joint return: ${summary}. Check the owners or recipients in Review & Fix. Community property allocation requires separate review.`;
      expectEq(warning.message, message, `nonJointSpouse ${c.name} message`);
    }
  }
}
