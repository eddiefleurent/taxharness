import {
  excludeSpouseW2sAndMiscs,
  form8615ParamsFor,
  mapTaxYears,
  miscOwner,
  nonJointFilingStatus,
  STATUTORY_PARAMS_BY_STATUS,
  TAX_PARAMS,
  taxParamsFor,
} from "../../src/tax/core/params.ts";

const pick = (row, keys) => Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));

const KINDS = {
  returnParams: (c) => {
    const params = taxParamsFor(c.year, c.status, ...(c.surviving === undefined ? [] : [c.surviving]));
    return { ...pick(params, c.returnKeys), ...pick(params.federal, c.federalKeys) };
  },
  statusTable: (c) => pick(STATUTORY_PARAMS_BY_STATUS[c.status], c.keys),
  yearTable: (c) => {
    const { taxYear, federal } = TAX_PARAMS[c.year];
    return { taxYear, ...pick(federal, c.keys), thresholds: Object.values(pick(federal.byStatus, c.statuses)).map((row) => row.niitThresholdCents) };
  },
  childTax: (c) => form8615ParamsFor(c.year),
  years: (c) => mapTaxYears((year) => year * c.scale),
  nonJoint: (c) => nonJointFilingStatus({ filingStatus: c.status, isQualifyingSurvivingSpouse: c.surviving }),
  miscOwner: (c) => miscOwner(c.form, { scheduleCOwner: c.scheduleCOwner }),
  primaryOnly: (c) => excludeSpouseW2sAndMiscs(c.input),
};

export function run(c) {
  return KINDS[c.kind](c);
}
