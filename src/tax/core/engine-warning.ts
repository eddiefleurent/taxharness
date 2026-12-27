import type { EngineWarningCode } from "./warning-readiness-policy.js";

export type { EngineWarningCode };

export type WarningTargetGroup =
  | "w2s"
  | "form1099Ints"
  | "form1099Divs"
  | "form1099Rs"
  | "form1099Necs"
  | "form1099Miscs"
  | "capitalLots"
  | "form1099Gs"
  | "form1099Ks"
  | "formW2Gs"
  | "form1098Es"
  | "form1099SAs";

export interface WarningTarget {
  section?: string;
  group?: WarningTargetGroup;
  index?: number;
  field?: string;
}

export interface EngineWarning {
  code: EngineWarningCode;
  message: string;
  target?: WarningTarget;
}
