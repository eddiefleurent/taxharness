const d = (dollars: number): number => Math.round(dollars * 100);

export interface SeRetirementYearParams {
  section415cLimitCents: number;
  electiveDeferral402gCents: number;
  catchUp50PlusCents: number;
  superCatchUp60To63Cents: number;
  simpleIraDeferralCapCents: number;
  simpleIraCatchUp50PlusCents: number;
  simpleIraSuperCatchUp60To63Cents: number;
  simpleApplicableIraDeferralCapCents: number;
  simpleApplicableIraCatchUp50PlusCents: number;
  simpleApplicableIraSuperCatchUp60To63Cents: number;
  mandatoryRothCatchUpFicaThresholdCents: number;
}

export const seRet = (
  limit415c: number,
  deferral402g: number,
  catchUp50: number,
  super60To63: number,
  simpleBase: number,
  simpleCatchUp50: number,
  simpleSuper60To63: number,
  mandatoryRothFica = 0,
  simpleApplicableBase = 0,
  simpleApplicableCatchUp50 = 0,
  simpleApplicableSuper60To63 = 0,
): SeRetirementYearParams => ({
  section415cLimitCents: d(limit415c),
  electiveDeferral402gCents: d(deferral402g),
  catchUp50PlusCents: d(catchUp50),
  superCatchUp60To63Cents: d(super60To63),
  simpleIraDeferralCapCents: d(simpleBase),
  simpleIraCatchUp50PlusCents: d(simpleCatchUp50),
  simpleIraSuperCatchUp60To63Cents: d(simpleSuper60To63),
  simpleApplicableIraDeferralCapCents: d(simpleApplicableBase),
  simpleApplicableIraCatchUp50PlusCents: d(simpleApplicableCatchUp50),
  simpleApplicableIraSuperCatchUp60To63Cents: d(simpleApplicableSuper60To63),
  mandatoryRothCatchUpFicaThresholdCents: d(mandatoryRothFica),
});
