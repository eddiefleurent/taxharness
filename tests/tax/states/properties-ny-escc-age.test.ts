import { expect, it } from "vitest";
import { calculateReturn } from "../../../src/tax/engine.js";

function resident(taxYear: 2022 | 2023, age: number, useBirthYear = false) {
  return calculateReturn({
    taxYear,
    filingStatus: "hoh",
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [
        {
          qualifyingChildUnder17: true,
          meetsCitizenshipRequirement: true,
          tin: "work_ssn",
          ...(useBirthYear ? { eicDetails: { birthYear: taxYear - age } } : { age }),
        },
      ],
    },
  }).state;
}

it("applies the 2022 IT-213 age-four floor only before the 2023 expansion", () => {
  for (const useBirthYear of [false, true]) {
    const boundary = resident(2022, 4, useBirthYear);
    expect(boundary.lines.find((row) => row.line === "63")?.amountCents).toBe(33_000);
    for (const age of [0, 1, 2, 3]) {
      const before = resident(2022, age, useBirthYear);
      expect(before.lines.find((row) => row.line === "63")?.amountCents ?? 0).toBe(0);
      expect(before.amountOwedCents - boundary.amountOwedCents).toBe(33_000);
      expect(resident(2023, age, useBirthYear).lines.find((row) => row.line === "63")?.amountCents).toBe(33_000);
    }
  }
});
