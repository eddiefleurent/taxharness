import type { TaxYear } from "../../src/tax/core/schemas.js";

export const wage = (cents: number, owner: "primary" | "spouse" = "primary", state = "") => ({
  id: `${owner}-${cents}`,
  employer: "Synthetic",
  owner,
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
  state,
});
export const dollars = (text: string | undefined): number =>
  text === undefined ? 0 : Math.round(Number(text.replace(/[,()]/g, "")) * 100) * (text.startsWith("(") ? -1 : 1);
export const stateLine = (lines: readonly { line: string; amountCents: number }[], line: string): number =>
  lines.find((entry) => entry.line === line)?.amountCents ?? 0;

export const AGED_ADDITIONAL: Record<TaxYear, { married: number; unmarried: number }> = {
  2022: { married: 140_000, unmarried: 175_000 },
  2023: { married: 150_000, unmarried: 185_000 },
  2024: { married: 155_000, unmarried: 195_000 },
  2025: { married: 160_000, unmarried: 200_000 },
  2026: { married: 165_000, unmarried: 205_000 },
};

export const EIC_CHILDLESS_OTHER: Record<TaxYear, number> = {
  2022: 1_648_000,
  2023: 1_764_000,
  2024: 1_859_100,
  2025: 1_910_400,
  2026: 1_954_000,
};
