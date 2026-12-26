import { describe, expect, it } from "vitest";
import { type Form8863Student, mergeForm8863WithStats } from "../../src/tax/form-8863-merge.js";
import { runProperty } from "../helpers/property-harness.js";

type Details = NonNullable<Form8863Student["details"]>;

const student = (id: string, details: Details | undefined, qualifiedExpensesCents = 400_000): Form8863Student => ({
  id,
  creditType: "aotc",
  qualifiedExpensesCents,
  meetsAotcEligibility: true,
  ...(details && { details }),
});

function combine(first: Form8863Student, second: Form8863Student, together: boolean) {
  const notices: string[] = [];
  const merged = mergeForm8863WithStats(
    together ? undefined : { students: [first] },
    { students: together ? [first, second] : [second] },
    undefined,
    (message) => notices.push(message),
  );
  return { count: merged.form8863?.students.length, notices };
}

describe("Form 8863 student identity", () => {
  it("asks about two records with one name when only one of them carries an SSN", () => {
    runProperty({
      name: "same name, one SSN",
      runs: 60,
      baseSeed: 0x8863_1001,
      generate: (rng) => ({
        ssn: `000-00-${rng.int(1000, 9999)}`,
        numberedFirst: rng.bool(),
        together: rng.bool(),
        spelling: rng.pick(["Ana Diaz", " ana  DIAZ "]),
        expensesCents: rng.pick([400_000, 150_000]),
      }),
      check: ({ ssn, numberedFirst, together, spelling, expensesCents }) => {
        const numbered = student("numbered", { name: "Ana Diaz", ssn });
        const named = student("named", { name: spelling }, expensesCents);
        const pair = numberedFirst ? combine(numbered, named, together) : combine(named, numbered, together);
        expect(pair.count).toBe(2);
        expect(pair.notices).toHaveLength(1);
        expect(pair.notices[0]).toContain("only one shows an SSN");
      },
    });
  });

  it("keeps two people with one name and different SSNs without asking", () => {
    const pair = combine(
      student("a", { name: "Ana Diaz", ssn: "000-00-1000" }),
      student("b", { name: "Ana Diaz", ssn: "000-00-1001" }),
      true,
    );
    expect(pair).toEqual({ count: 2, notices: [] });
  });

  it("does not ask about an unrelated name", () => {
    const pair = combine(student("a", { name: "Ana Diaz", ssn: "000-00-1000" }), student("b", { name: "Bo Diaz" }), true);
    expect(pair).toEqual({ count: 2, notices: [] });
  });

  it("keeps identical records with no name or SSN and says so instead of dropping one silently", () => {
    runProperty({
      name: "unnamed twins",
      runs: 30,
      baseSeed: 0x8863_1002,
      generate: (rng) => ({
        first: rng.pick<Details | undefined>([{ institution: "State U" }, { institution: "State U", name: "", ssn: " " }]),
        second: rng.pick<Details | undefined>([{ institution: " state  u" }, { institution: "State U", name: "  " }]),
      }),
      check: ({ first, second }) => {
        const together = combine(student("a", first), student("b", second), true);
        expect(together.count).toBe(2);
        expect(together.notices).toHaveLength(1);
        const uploadedAgain = combine(student("a", first), student("b", second), false);
        expect(uploadedAgain).toEqual({ count: 1, notices: [] });
      },
    });
  });

  it("treats missing and empty details as the same unnamed record", () => {
    expect(combine(student("a", undefined), student("b", {}), false)).toEqual({ count: 1, notices: [] });
  });
});
