export interface FilingPlanField {
  label: string;
  amountCents?: number;
  amountUsd?: string;
  value?: string;
}

export interface FilingPlanSection {
  id: string;
  title: string;
  wizardOrder: number;
  present: boolean;
  notes: string[];
  items: FilingPlanField[];
}
