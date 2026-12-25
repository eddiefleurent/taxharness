import { sumSafeCents } from "./money.js";

type StatutoryW2Like = {
  owner?: "primary" | "spouse";
  box1WagesCents: number;
  box5MedicareWagesCents?: number;
  box16StateWagesCents?: number;
  box13?: { statutoryEmployee?: boolean };
};

type StatutoryBizLike = { owner?: "primary" | "spouse"; statutoryEmployee?: boolean; grossReceiptsCents?: number };

type StatutoryNormalizeInput<TW2 extends StatutoryW2Like = StatutoryW2Like> = {
  w2s?: readonly TW2[];
  scheduleCBusinesses?: readonly StatutoryBizLike[];
};

export function ownerStatutoryW2TotalCents(w2s: readonly StatutoryW2Like[], owner: "primary" | "spouse"): number {
  return sumSafeCents(
    w2s
      .filter((w) => (w.owner ?? "primary") === owner && w.box13?.statutoryEmployee === true && w.box1WagesCents > 0)
      .map((w) => w.box1WagesCents),
  );
}

export function ownerStatutoryBizReceiptsCents(input: StatutoryNormalizeInput, owner: "primary" | "spouse"): number {
  return sumSafeCents(
    (input.scheduleCBusinesses ?? [])
      .filter((b) => (b.owner ?? "primary") === owner && b.statutoryEmployee === true)
      .map((b) => b.grossReceiptsCents ?? 0),
  );
}

function isOwnerStatutoryW2Covered(input: StatutoryNormalizeInput, owner: "primary" | "spouse"): boolean {
  const w2Total = ownerStatutoryW2TotalCents(input.w2s ?? [], owner);
  return w2Total > 0 && ownerStatutoryBizReceiptsCents(input, owner) >= w2Total;
}

export function normalizeStatutoryEmployeeW2s<T extends StatutoryNormalizeInput>(input: T, includesSpouse: boolean): T {
  const primaryCovered = isOwnerStatutoryW2Covered(input, "primary");
  const spouseCovered = includesSpouse && isOwnerStatutoryW2Covered(input, "spouse");
  if (!primaryCovered && !spouseCovered) return input;
  return {
    ...input,
    w2s: (input.w2s ?? []).map((w) => {
      if (w.box13?.statutoryEmployee !== true || w.box1WagesCents <= 0) return w;
      const covered = w.owner === "spouse" ? spouseCovered : primaryCovered;
      if (!covered) return w;
      return { ...w, box1WagesCents: 0, box5MedicareWagesCents: w.box5MedicareWagesCents ?? w.box1WagesCents, box16StateWagesCents: 0 };
    }),
  };
}
