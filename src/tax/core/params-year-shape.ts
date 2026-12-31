export interface TaxBracket {
  upToCents: number;
  rate: number;
}

export interface AmtStatusParams {
  exemptionCents: number;
  phaseoutThresholdCents: number;
  rate28ThresholdCents: number;
}

export interface Form2441PhaseDownStage {
  at: number;
  step: number;
  floor: number;
}

export interface Form2441StatusParams {
  oneLimit: number;
  twoLimit: number;
  exclLimit: number;
  deemedOne: number;
  deemedTwo: number;
  maxRate: number;
  mfsNeedsEx: boolean;
  stages: readonly Form2441PhaseDownStage[];
}

export interface ObbbStepPhaseoutCap {
  ok: boolean;
  max: number;
  at: number;
  step: number;
  drop: number;
}

export interface ObbbSeniorParams {
  ok: boolean;
  per: number;
  maxN: number;
  at: number;
  rate: number;
}

export interface ObbbDeductionsStatusParams {
  tips: ObbbStepPhaseoutCap;
  overtime: ObbbStepPhaseoutCap;
  senior: ObbbSeniorParams;
  auto: ObbbStepPhaseoutCap;
  charityCap: number;
}

export interface FederalStatusTable {
  standardDeductionCents: number;
  ordinaryBrackets: TaxBracket[];
  ltcgBrackets: TaxBracket[];
  qbiThresholdCents: number;
  qbiPhaseInRangeCents: number;
  amt: AmtStatusParams;
}

export interface SaltLimit {
  capCents: number;
  floorCents: number;
  phaseDown?: { thresholdCents: number; rate: number; separateReturnHalf?: boolean };
}

export interface Form5329YearParams {
  firstTimeHomebuyerLifetimeCapCents: number;
  birthOrAdoptionPerChildCapCents: number;
  disasterPerEventCapCents: number;
  domesticAbuseCapCents: number;
  emergencyPersonalExpenseCapCents: number;
  longTermCareAnnualCapCents: number;
  publicSafety25YearAfterYmd?: number;
  terminalIllnessAfterYmd?: number;
  longTermCareAfterYmd?: number;
  rmdAge: number;
  rmdStandardRateNum: bigint;
  rmdStandardRateDen: bigint;
  rmdReducedRateNum: bigint;
  rmdReducedRateDen: bigint;
  rmdReducedRateAvailable: boolean;
}
