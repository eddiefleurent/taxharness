import type { FilingStateCode } from "../tax/core/index.js";
import { CALCULATED_STATES, STATE_NAMES } from "../tax/states/registry.js";

export interface StateFilingPortal {
  code: FilingStateCode;
  stateName: string;
  agencyName: string;
  efileUrl: string;
  paymentUrl: string;
}

type PortalEntry = Omit<StateFilingPortal, "code" | "stateName">;

const PORTALS: Record<FilingStateCode, PortalEntry | undefined> = {
  AK: undefined,
  AL: {
    agencyName: "Alabama Department of Revenue",
    efileUrl: "https://myalabamataxes.alabama.gov/",
    paymentUrl: "https://revenue.alabama.gov/pay/",
  },
  AR: {
    agencyName: "Arkansas Department of Finance and Administration",
    efileUrl: "https://atap.arkansas.gov/",
    paymentUrl: "https://www.dfa.arkansas.gov/",
  },
  AZ: { agencyName: "Arizona Department of Revenue", efileUrl: "https://azdor.gov/", paymentUrl: "https://azdor.gov/" },
  CA: {
    agencyName: "California Franchise Tax Board",
    efileUrl: "https://www.ftb.ca.gov/file/ways-to-file/online/calfile/index.asp",
    paymentUrl: "https://www.ftb.ca.gov/pay/",
  },
  CO: { agencyName: "Colorado Department of Revenue", efileUrl: "https://tax.colorado.gov/", paymentUrl: "https://tax.colorado.gov/" },
  CT: {
    agencyName: "Connecticut Department of Revenue Services",
    efileUrl: "https://drs.ct.gov/ets/",
    paymentUrl: "https://drs.ct.gov/pay/",
  },
  DC: {
    agencyName: "District of Columbia Office of Tax and Revenue",
    efileUrl: "https://mytax.dc.gov/",
    paymentUrl: "https://otr.cfo.dc.gov/",
  },
  DE: {
    agencyName: "Delaware Division of Revenue",
    efileUrl: "https://revenue.delaware.gov/",
    paymentUrl: "https://revenue.delaware.gov/",
  },
  FL: undefined,
  GA: { agencyName: "Georgia Department of Revenue", efileUrl: "https://gtc.dor.ga.gov/", paymentUrl: "https://dor.georgia.gov/" },
  HI: { agencyName: "Hawaii Department of Taxation", efileUrl: "https://hitax.hawaii.gov/", paymentUrl: "https://hitax.hawaii.gov/" },
  IA: { agencyName: "Iowa Department of Revenue", efileUrl: "https://tax.iowa.gov/", paymentUrl: "https://tax.iowa.gov/" },
  ID: { agencyName: "Idaho State Tax Commission", efileUrl: "https://tap.tax.idaho.gov/", paymentUrl: "https://tax.idaho.gov/" },
  IL: { agencyName: "Illinois Department of Revenue", efileUrl: "https://mytax.illinois.gov/", paymentUrl: "https://mytax.illinois.gov/" },
  IN: { agencyName: "Indiana Department of Revenue", efileUrl: "https://intime.dor.in.gov/", paymentUrl: "https://www.in.gov/dor/" },
  KS: { agencyName: "Kansas Department of Revenue", efileUrl: "https://www.ksrevenue.gov/", paymentUrl: "https://www.ksrevenue.gov/" },
  KY: {
    agencyName: "Kentucky Department of Revenue",
    efileUrl: "https://www.revenue.ky.gov/Pages/Individual-Tax.aspx",
    paymentUrl: "https://www.revenue.ky.gov/Pages/default.aspx",
  },
  LA: {
    agencyName: "Louisiana Department of Revenue",
    efileUrl: "https://latap.revenue.louisiana.gov/",
    paymentUrl: "https://www.revenue.louisiana.gov/",
  },
  MA: {
    agencyName: "Massachusetts Department of Revenue",
    efileUrl: "https://www.mass.gov/orgs/massachusetts-department-of-revenue",
    paymentUrl: "https://www.mass.gov/orgs/massachusetts-department-of-revenue",
  },
  MD: {
    agencyName: "Maryland Comptroller of Maryland",
    efileUrl: "https://www.marylandtaxes.gov/",
    paymentUrl: "https://www.marylandtaxes.gov/",
  },
  ME: {
    agencyName: "Maine Revenue Services",
    efileUrl: "https://www.maine.gov/revenue/taxes/",
    paymentUrl: "https://www.maine.gov/tax/portal/portal/individual/individual.html",
  },
  MI: {
    agencyName: "Michigan Department of Treasury",
    efileUrl: "https://www.michigan.gov/taxes/",
    paymentUrl: "https://www.michigan.gov/taxes/individuals/payments",
  },
  MN: { agencyName: "Minnesota Department of Revenue", efileUrl: "https://mn.gov/revenue/", paymentUrl: "https://mn.gov/revenue/" },
  MO: { agencyName: "Missouri Department of Revenue", efileUrl: "https://mytax.mo.gov/", paymentUrl: "https://dor.mo.gov/" },
  MS: {
    agencyName: "Mississippi Department of Revenue",
    efileUrl: "https://tap.dor.ms.gov/",
    paymentUrl: "https://www.dor.ms.gov/taxpayer-access-point-tap",
  },
  MT: { agencyName: "Montana Department of Revenue", efileUrl: "https://tap.dor.mt.gov/", paymentUrl: "https://tap.dor.mt.gov/" },
  NC: { agencyName: "North Carolina Department of Revenue", efileUrl: "https://www.ncdor.gov/", paymentUrl: "https://www.ncdor.gov/" },
  ND: { agencyName: "North Dakota Tax Commissioner", efileUrl: "https://dor.nd.gov/file-efile", paymentUrl: "https://dor.nd.gov/pay" },
  NE: {
    agencyName: "Nebraska Department of Revenue",
    efileUrl: "https://revenue.nebraska.gov/",
    paymentUrl: "https://revenue.nebraska.gov/",
  },
  NH: undefined,
  NJ: {
    agencyName: "New Jersey Division of Taxation",
    efileUrl: "https://www.nj.gov/treasury/taxation/",
    paymentUrl: "https://www.nj.gov/treasury/taxation/payments/",
  },
  NM: {
    agencyName: "New Mexico Taxation and Revenue Department",
    efileUrl: "https://www.tax.newmexico.gov/",
    paymentUrl: "https://tap.tax.newmexico.gov/",
  },
  NV: undefined,
  NY: {
    agencyName: "New York State Tax Department",
    efileUrl: "https://www.tax.ny.gov/pit/file/",
    paymentUrl: "https://www.tax.ny.gov/pay/",
  },
  OH: { agencyName: "Ohio Department of Taxation", efileUrl: "https://eservices.tax.ohio.gov/", paymentUrl: "https://tax.ohio.gov/" },
  OK: { agencyName: "Oklahoma Tax Commission", efileUrl: "https://oktap.tax.ok.gov/", paymentUrl: "https://oklahoma.gov/tax.html" },
  OR: {
    agencyName: "Oregon Department of Revenue",
    efileUrl: "https://www.oregon.gov/dor/Pages/index.aspx",
    paymentUrl: "https://www.oregon.gov/dor/Pages/index.aspx",
  },
  PA: {
    agencyName: "Pennsylvania Department of Revenue",
    efileUrl: "https://mypath.pa.gov/",
    paymentUrl: "https://www.pa.gov/agencies/revenue.html",
  },
  RI: {
    agencyName: "Rhode Island Division of Taxation",
    efileUrl: "https://www.ri.gov/taxation/",
    paymentUrl: "https://www.ri.gov/taxation/payments/",
  },
  SC: {
    agencyName: "South Carolina Department of Revenue",
    efileUrl: "https://mydorway.dor.sc.gov/",
    paymentUrl: "https://dor.sc.gov/pay/",
  },
  SD: undefined,
  TN: undefined,
  TX: undefined,
  UT: { agencyName: "Utah State Tax Commission", efileUrl: "https://tap.utah.gov/", paymentUrl: "https://tap.utah.gov/" },
  VA: {
    agencyName: "Virginia Department of Taxation",
    efileUrl: "https://www.tax.virginia.gov/",
    paymentUrl: "https://www.tax.virginia.gov/",
  },
  VT: {
    agencyName: "Vermont Department of Taxes",
    efileUrl: "https://www.myvtax.vermont.gov/",
    paymentUrl: "https://tax.vermont.gov/pay/",
  },
  WA: undefined,
  WI: { agencyName: "Wisconsin Department of Revenue", efileUrl: "https://www.revenue.wi.gov/", paymentUrl: "https://www.revenue.wi.gov/" },
  WV: { agencyName: "West Virginia Tax Division", efileUrl: "https://mytaxes.wvtax.gov/", paymentUrl: "https://tax.wv.gov/" },
  WY: undefined,
};

export const STATE_FILING_PORTALS: readonly StateFilingPortal[] = CALCULATED_STATES.flatMap((code) => {
  const entry = PORTALS[code];
  return entry ? [{ code, stateName: STATE_NAMES[code], ...entry }] : [];
});

export function stateFilingPortalsFor(codes: readonly string[]): StateFilingPortal[] {
  const wanted = new Set(codes);
  return STATE_FILING_PORTALS.filter((portal) => wanted.has(portal.code));
}

export { stateAmendmentFormName } from "./filing-plan-state-amendments.js";
