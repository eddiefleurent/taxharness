import type { TaxYear } from "./tax-year.js";

export type ParamIndexingKind = "indexed" | "statutory_frozen";
export type AmendmentExpectation =
  number | "added" | "removed" | "unchanged" | ((fromValue: number | undefined, toValue: number | undefined, path: string) => boolean);
export interface ParamAmendment {
  citation: string;
  expect: AmendmentExpectation;
}
export interface ParamIndexingPolicy {
  kind: ParamIndexingKind;
  statute: string;
  indexedAfterYear?: number;
  amendedYears?: Partial<Record<TaxYear, ParamAmendment>>;
  frozenSinceYear?: number;
  notes?: string;
}
