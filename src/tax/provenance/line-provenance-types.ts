import type { FilingStatus, TaxYear } from "../core/schemas.js";

export interface ProvenanceFact {
  id: string;
  label: string;
  source: string;
  amountCents?: number;
  summary?: string;
}

export interface ProvenanceAssumption {
  id: string;
  statement: string;
  reason: string;
  amountCents?: number;
}

export interface ProvenanceStep {
  id: string;
  ruleId: string;
  citation: string;
  statement: string;
  from: string[];
  amountCents: number;
}

export interface LineProvenance {
  form: string;
  line: string;
  label: string;
  amountCents: number;
  given: ProvenanceFact[];
  assumed: ProvenanceAssumption[];
  steps: ProvenanceStep[];
}

export interface ReturnProvenance {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  federal: LineProvenance[];
  states: Record<string, LineProvenance[]>;
}
