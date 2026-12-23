export interface TxfRecord {
  type: "D" | "S";
  code: number;
  line: number;
  description: string;
  dates?: string[];
  amounts: number[];
  copy?: number;
}
