import type { TaxYear } from "./tax-year.js";

export const SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS: Record<TaxYear, number> = {
  2022: 240_000,
  2023: 260_000,
  2024: 270_000,
  2025: 280_000,
  2026: 300_000,
};

export const FORM_2210_QUARTERLY_RATE_BPS: Record<number, readonly [number, number, number, number]> = {
  2022: [300, 400, 500, 600],
  2023: [700, 700, 700, 800],
  2024: [800, 800, 800, 800],
  2025: [700, 700, 700, 700],
  2026: [700, 600, 700, 700],
  2027: [800, 800, 800, 800],
};
