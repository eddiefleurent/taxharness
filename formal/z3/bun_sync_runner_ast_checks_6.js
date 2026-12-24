import { resolveRegularForm1116RateGroups } from "../../src/tax/brackets.ts";
import { studentLoanExclusionAddBackCents } from "../../src/tax/core/individual-adjustments.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { mergeForm8863WithStats } from "../../src/tax/form-8863-merge.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertContains(messages, needle, label) {
  if (!messages.some((message) => message.includes(needle))) {
    throw new RangeError(`${label}: expected message containing ${JSON.stringify(needle)}, got ${JSON.stringify(messages)}`);
  }
}

function student(id, expenses, details, creditType = "aotc") {
  return {
    id,
    creditType,
    qualifiedExpensesCents: expenses,
    ...(details === undefined ? {} : { details }),
  };
}

function form8863Checks() {
  const ssnCollision = mergeForm8863WithStats(
    { students: [student("b-1", 100_000, { name: "Alpha", ssn: "1" })] },
    { students: [student("i-1", 200_000, { name: "Beta", ssn: "1" })] },
  );
  assertEq(ssnCollision.form8863?.students.length, 1, "f8863 single-digit ssn deduplicates");
  assertEq(ssnCollision.skipped, 1, "f8863 single-digit ssn skipped count");

  const nameCollision = mergeForm8863WithStats(
    { students: [student("b-1", 100_000, { name: "A" })] },
    { students: [student("i-1", 200_000, { name: "A" })] },
  );
  assertEq(nameCollision.form8863?.students.length, 1, "f8863 single-letter name deduplicates");
  assertEq(nameCollision.skipped, 1, "f8863 single-letter name skipped count");

  const conflictCases = [
    {
      label: "expenses",
      base: student("b-1", 100_000, { ssn: "123456789", institution: "State", name: "Alex" }),
      incoming: student("i-1", 200_000, { ssn: "123456789", institution: "State", name: "Alex" }),
    },
    {
      label: "credit type",
      base: student("b-1", 100_000, { ssn: "123456789", institution: "State", name: "Alex" }, "aotc"),
      incoming: student("i-1", 100_000, { ssn: "123456789", institution: "State", name: "Alex" }, "llc"),
    },
    {
      label: "institution",
      base: student("b-1", 100_000, { ssn: "123456789", institution: "State", name: "Alex" }),
      incoming: student("i-1", 100_000, { ssn: "123456789", institution: "Community", name: "Alex" }),
    },
  ];
  for (const entry of conflictCases) {
    const warnings = [];
    const result = mergeForm8863WithStats(
      { students: [entry.base] },
      { students: [entry.incoming] },
      undefined,
      (message) => warnings.push(message),
    );
    assertEq(result.form8863?.students.length, 1, `f8863 ${entry.label} conflict keeps one`);
    assertEq(result.skipped, 1, `f8863 ${entry.label} conflict skipped`);
    assertEq(warnings.length, 1, `f8863 ${entry.label} conflict warning count`);
    assertContains(warnings, "conflicting Form 1098-T", `f8863 ${entry.label} conflict warning text`);
  }

  const duplicateWarnings = [];
  const duplicateName = {
    students: [
      student("i-1", 100_000, { name: "A", institution: "State" }),
      student("i-2", 100_000, { name: "A", institution: "State" }),
    ],
  };
  const duplicateNameResult = mergeForm8863WithStats(undefined, duplicateName, undefined, (message) =>
    duplicateWarnings.push(message),
  );
  assertEq(duplicateNameResult.form8863?.students.length, 2, "f8863 identical name-only duplicates kept");
  assertEq(duplicateNameResult.added, 2, "f8863 identical name-only added count");
  assertEq(duplicateNameResult.skipped, 0, "f8863 identical name-only skipped count");
  assertEq(duplicateWarnings.length, 1, "f8863 identical name-only warning count");
  assertContains(duplicateWarnings, "Kept multiple Form 8863", "f8863 duplicate warning text");

  const ssnNameWarnings = [];
  const ssnNameDuplicates = {
    students: [
      student("i-1", 100_000, { ssn: "12345", name: "Alpha", institution: "State" }),
      student("i-2", 100_000, { ssn: "12345", name: "Alpha", institution: "State" }),
    ],
  };
  const ssnNameResult = mergeForm8863WithStats(undefined, ssnNameDuplicates, undefined, (message) =>
    ssnNameWarnings.push(message),
  );
  assertEq(ssnNameResult.form8863?.students.length, 1, "f8863 ssn duplicate skipped");
  assertEq(ssnNameResult.added, 1, "f8863 ssn duplicate added count");
  assertEq(ssnNameResult.skipped, 1, "f8863 ssn duplicate skipped count");
  assertEq(ssnNameWarnings.length, 0, "f8863 ssn duplicate no warning");

  const unnamedWarnings = [];
  const unnamedDuplicates = {
    students: [
      student("i-1", 100_000, { institution: "State" }),
      student("i-2", 100_000, { institution: "State" }),
    ],
  };
  const unnamedResult = mergeForm8863WithStats(undefined, unnamedDuplicates, undefined, (message) =>
    unnamedWarnings.push(message),
  );
  assertEq(unnamedResult.form8863?.students.length, 1, "f8863 unnamed duplicate skipped");
  assertEq(unnamedResult.added, 1, "f8863 unnamed duplicate added count");
  assertEq(unnamedResult.skipped, 1, "f8863 unnamed duplicate skipped count");
  assertEq(unnamedWarnings.length, 0, "f8863 unnamed duplicate no warning");

  const conflictingDuplicateWarnings = [];
  const conflictingDuplicates = {
    students: [
      student("i-1", 100_000, { name: "A", institution: "State" }),
      student("i-2", 200_000, { name: "A", institution: "State" }),
    ],
  };
  const conflictingDuplicateResult = mergeForm8863WithStats(
    undefined,
    conflictingDuplicates,
    undefined,
    (message) => conflictingDuplicateWarnings.push(message),
  );
  assertEq(conflictingDuplicateResult.form8863?.students.length, 1, "f8863 conflicting duplicate skipped");
  assertEq(conflictingDuplicateResult.skipped, 1, "f8863 conflicting duplicate skipped count");
  assertEq(conflictingDuplicateWarnings.length, 1, "f8863 conflicting duplicate warning count");
  assertContains(conflictingDuplicateWarnings, "conflicting Form 1098-T", "f8863 conflicting duplicate warning text");

  const uniqueIncoming = { students: [student("u-1", 100_000, { ssn: "999", name: "Unique" })] };
  const uniqueWarnings = [];
  const uniqueResult = mergeForm8863WithStats(undefined, uniqueIncoming, undefined, (message) =>
    uniqueWarnings.push(message),
  );
  assertEq(uniqueResult.form8863?.students.length, 1, "f8863 unique initial kept");
  assertEq(uniqueResult.added, 1, "f8863 unique initial added");
  assertEq(uniqueResult.skipped, 0, "f8863 unique initial skipped");
  assertEq(uniqueWarnings.length, 0, "f8863 unique initial no warning");
  assertEq(uniqueResult.form8863 === uniqueIncoming, true, "f8863 unique initial preserves input reference");

  const cohort = (count) =>
    Array.from({ length: count }, (_, index) =>
      student(`c-${index}`, 100_000, {
        ssn: `900-00-${String(index).padStart(4, "0")}`,
        name: `Cohort ${index}`,
      }),
    );
  const incoming20 = { students: cohort(20) };
  const warnings20 = [];
  const result20 = mergeForm8863WithStats(undefined, incoming20, (message) => warnings20.push(message));
  assertEq(result20.form8863?.students.length, 20, "f8863 twenty students kept");
  assertEq(result20.added, 20, "f8863 twenty students added");
  assertEq(result20.skipped, 0, "f8863 twenty students skipped");
  assertEq(warnings20.length, 0, "f8863 twenty students no overflow");
  assertEq(result20.form8863 === incoming20, true, "f8863 twenty students preserves input reference");

  const incoming22 = { students: cohort(22) };
  const warnings22 = [];
  const result22 = mergeForm8863WithStats(undefined, incoming22, (message) => warnings22.push(message));
  assertEq(result22.form8863?.students.length, 20, "f8863 twenty-two students capped");
  assertEq(result22.form8863?.students[0]?.id, "c-0", "f8863 cap first student");
  assertEq(result22.form8863?.students[19]?.id, "c-19", "f8863 cap last student");
  assertEq(result22.added, 20, "f8863 overflow added count");
  assertEq(result22.skipped, 0, "f8863 overflow skipped count");
  assertEq(warnings22.length, 1, "f8863 overflow warning count");
  assertContains(warnings22, "only 20 students", "f8863 overflow warning text");

  const base = {
    students: [
      student("b-0", 100_000, { ssn: "111-11-1111", name: "Base Zero" }),
      student("b-1", 100_000, { ssn: "222-22-2222", name: "Base One" }),
    ],
  };
  const additionWarnings = [];
  const addition = mergeForm8863WithStats(
    base,
    { students: [student("n-1", 100_000, { ssn: "333-33-3333", name: "New One" })] },
    (message) => additionWarnings.push(message),
  );
  assertEq(addition.form8863?.students.length, 3, "f8863 merge addition length");
  assertEq(addition.added, 1, "f8863 merge addition stats");
  assertEq(addition.skipped, 0, "f8863 merge addition skipped");
  assertEq(additionWarnings.length, 0, "f8863 merge addition no warnings");

  const empty = mergeForm8863WithStats(undefined, undefined);
  assertEq(empty.form8863, undefined, "f8863 empty merge result");
  assertEq(empty.added, 0, "f8863 empty merge added");
  assertEq(empty.skipped, 0, "f8863 empty merge skipped");
}

function resolveRateGroupChecks() {
  const cases = [
    [1000, 0, 0, 0, 0, 500, [0, 0, 0]],
    [1000, 1, 0, 0, 1000, 500, [1, 0, 0]],
    [500, 1000, 0, 0, 1000, 500, [1000, 0, 0]],
    [500, 1000, 1, 0, 1000, 500, [500, 0, 0]],
    [500, 1000, 0, 1, 1000, 500, [500, 0, 0]],
    [1000, 1000, 200, 100, 1000, 100, [700, 100, 100]],
    [0, 1000, 200, 100, 1000, 100, [0, 0, 0]],
    [1000, 1000, 200, 100, 0, 100, [1000, 0, 0]],
    [1000, 1000, 500, 100, 300, 100, [700, 200, 0]],
    [1000, 1000, 0, 100, 1000, 100, [900, 0, 0]],
    [1000, 1000, 200, 0, 1000, 100, [800, 100, 0]],
    [3000, 1000, 200, 100, 1000, 500, [700, 200, 100]],
    [1000, 1000, 200, 100, 1000, 0, [700, 200, 100]],
  ];
  for (const [line18, ncg, unrecaptured, rate28, scheduleD10, ceiling24, expected] of cases) {
    const actual = resolveRegularForm1116RateGroups(
      line18,
      ncg,
      unrecaptured,
      rate28,
      scheduleD10,
      ceiling24,
    );
    const label = `form1116 rate groups ${line18}/${ncg}/${unrecaptured}/${rate28}/${scheduleD10}/${ceiling24}`;
    assertEq(actual.worldwideNetCapitalGainCents, expected[0], `${label} ncg`);
    assertEq(actual.worldwide25Cents, expected[1], `${label} 25`);
    assertEq(actual.worldwide28Cents, expected[2], `${label} 28`);
  }
}

function studentLoanExclusionChecks() {
  const math = makeLineMath("cents");
  assertEq(
    studentLoanExclusionAddBackCents({}, 99_900, math),
    0,
    "student loan addback undefined fallbacks",
  );
  assertEq(
    studentLoanExclusionAddBackCents(
      {
        form8815: {
          totalProceedsCents: 0,
          interestRedeemedCents: 0,
          qualifiedHigherEducationExpensesCents: 0,
        },
        iraDeduction: { excludedSavingsBondInterestCents: 500_000 },
      },
      200_000,
      math,
    ),
    500_000,
    "student loan addback zero form8815 uses manual bond",
  );
  assertEq(
    studentLoanExclusionAddBackCents(
      {
        form8815: {
          totalProceedsCents: 100_000,
          interestRedeemedCents: 0,
          qualifiedHigherEducationExpensesCents: 0,
        },
        iraDeduction: { excludedSavingsBondInterestCents: 500_000 },
      },
      200_000,
      math,
    ),
    200_000,
    "student loan addback one form8815 activity uses applied",
  );
  assertEq(
    studentLoanExclusionAddBackCents(
      {
        form8815: {
          totalProceedsCents: 0,
          interestRedeemedCents: 100_000,
          qualifiedHigherEducationExpensesCents: 0,
        },
        iraDeduction: { excludedSavingsBondInterestCents: 500_000 },
      },
      200_000,
      math,
    ),
    200_000,
    "student loan addback second form8815 activity uses applied",
  );
  for (const field of ["totalProceedsCents", "interestRedeemedCents", "qualifiedHigherEducationExpensesCents"]) {
    assertEq(
      studentLoanExclusionAddBackCents(
        {
          form8815: { [field]: 1 },
          iraDeduction: { excludedSavingsBondInterestCents: 500_000 },
        },
        200_000,
        math,
      ),
      200_000,
      `student loan addback one-cent ${field} uses applied`,
    );
  }
  assertEq(
    studentLoanExclusionAddBackCents(
      {
        iraDeduction: { excludedSavingsBondInterestCents: 100_000 },
        form8582MagiAdjustments: { excludedSavingsBondInterestCents: 400_000 },
      },
      0,
      math,
    ),
    400_000,
    "student loan addback takes larger manual bond",
  );
  assertEq(
    studentLoanExclusionAddBackCents(
      {
        iraDeduction: { excludedEmployerAdoptionBenefitsCents: 100_000 },
        form8815: { excludedEmployerAdoptionBenefitsCents: 500_000 },
        form8582MagiAdjustments: { excludedEmployerAdoptionBenefitsCents: 300_000 },
      },
      0,
      math,
    ),
    500_000,
    "student loan addback takes larger adoption exclusion",
  );
}

export function runAstMutationChecks6() {
  form8863Checks();
  resolveRateGroupChecks();
  studentLoanExclusionChecks();
}
