import type { FilingStatus } from "./schemas.js";

export const FILING_STATUS_LABELS = {
  single: "Single",
  mfj: "Married filing jointly",
  hoh: "Head of household",
  mfs: "Married filing separately",
} satisfies Record<FilingStatus, string>;
