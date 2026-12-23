import { z } from "zod";

export const TAX_YEARS = [2022, 2023, 2024, 2025, 2026] as const;
export const TaxYearSchema = z.union([z.literal(2022), z.literal(2023), z.literal(2024), z.literal(2025), z.literal(2026)]);
export type TaxYear = z.infer<typeof TaxYearSchema>;

export const RoundingModeSchema = z.enum(["cents", "wholeDollar"]);
export type RoundingMode = z.infer<typeof RoundingModeSchema>;
