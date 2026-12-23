import type { EngineWarningCode } from "./warning-readiness-policy.js";

export type { EngineWarningCode };

export type WarningTargetGroup =
  "w2s" | "form1099Ints" | "form1099Divs" | "capitalLots" | "form1099Gs" | "form1099Ks" | "formW2Gs" | "form1098Es" | "form1099SAs";

export interface WarningTarget {
  section?: string;
  group?: WarningTargetGroup;
  index?: number;
  field?: string;
}

export interface EngineWarning {
  code: EngineWarningCode | (string & {});
  message: string;
  target?: WarningTarget;
}
