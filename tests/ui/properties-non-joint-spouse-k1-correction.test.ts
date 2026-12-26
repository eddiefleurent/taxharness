import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { correctSpouseOwnersToPrimary } from "../../src/ui/review/review-edits.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const NON_JOINT_MODES: readonly { filingStatus: FilingStatus; qualifyingSurvivingSpouse?: boolean }[] = [
  { filingStatus: "single" },
  { filingStatus: "mfs" },
  { filingStatus: "hoh" },
  { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
];

type Owner = "primary" | "spouse";
type K1Shape = "scheduleK1s" | "k1s" | "both";

function k1Return(shape: K1Shape, owner: Owner, amountCents: number, mode: (typeof NON_JOINT_MODES)[number]): TaxReturnInputDraft {
  return cleanReturn({
    state: "none",
    ...mode,
    ...(shape !== "k1s"
      ? { scheduleK1s: [{ id: "detail-k1", entityName: "Detail LLC", form: "1065", owner, interestCents: amountCents }] }
      : {}),
    ...(shape !== "scheduleK1s" ? { k1s: [{ entityName: "Summary LP", entityType: "P", owner, nonpassiveIncomeCents: amountCents }] } : {}),
  });
}

const blocksOnSpouseIncome = (input: TaxReturnInputDraft): boolean =>
  calculateReturn(input).warnings.some((warning) => warning.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");

describe("non-joint spouse K-1 correction", () => {
  it("property: correcting spouse owners clears the K-1 blocker and taxes the K-1 like a primary-owned one", () => {
    runProperty({
      name: "spouse K-1 corrected to primary",
      runs: 36,
      baseSeed: 0x500b_2025,
      generate: (rng) => ({
        shape: rng.pick<K1Shape>(["scheduleK1s", "k1s", "both"]),
        amountCents: rng.int(1_000, 60_000) * 100,
        mode: rng.pick(NON_JOINT_MODES),
      }),
      check: ({ shape, amountCents, mode }) => {
        const input = k1Return(shape, "spouse", amountCents, mode);
        expect(blocksOnSpouseIncome(input)).toBe(true);

        const corrected = correctSpouseOwnersToPrimary(input);

        expect(blocksOnSpouseIncome(corrected)).toBe(false);
        expect(calculateReturn(corrected).federal.totalIncomeCents).toBe(
          calculateReturn(k1Return(shape, "primary", amountCents, mode)).federal.totalIncomeCents,
        );
        expect(correctSpouseOwnersToPrimary(corrected)).toBe(corrected);
      },
    });
  });
});
