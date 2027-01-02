import type { FilingStateCode } from "./core/index.js";
import type { StateCode } from "./core/schemas.js";

interface StateTaxStatute {
  statute: string;
  ostcStatute?: string;
  publication?: string;
  wholeDollarPublication?: string;
}

export const STATE_TAX_STATUTES: Record<FilingStateCode, StateTaxStatute> = {
  AK: { statute: "Alaska Stat. § 43.20 (no broad personal income tax)" },
  AL: { statute: "Ala. Code § 40-18-5", ostcStatute: "Ala. Code § 40-18-21" },
  AR: { statute: "Ark. Code Ann. § 26-51-201", ostcStatute: "Ark. Code Ann. § 26-51-504" },
  AZ: { statute: "A.R.S. § 43-1011", ostcStatute: "A.R.S. § 43-1071" },
  CA: { statute: "Cal. Rev. & Tax. Code § 17041", ostcStatute: "Cal. Rev. & Tax. Code § 18001" },
  CO: { statute: "C.R.S. § 39-22-104", ostcStatute: "C.R.S. § 39-22-108" },
  CT: { statute: "Conn. Gen. Stat. § 12-700", ostcStatute: "Conn. Gen. Stat. § 12-704" },
  DC: { statute: "D.C. Code § 47-1806.03", ostcStatute: "D.C. Code § 47-1806.04" },
  DE: { statute: "30 Del. C. § 1102", ostcStatute: "30 Del. C. § 1111" },
  FL: { statute: "Fla. Const. art. VII, § 5 (no personal income tax)" },
  GA: { statute: "O.C.G.A. § 48-7-20", ostcStatute: "O.C.G.A. § 48-7-28" },
  HI: { statute: "Haw. Rev. Stat. § 235-51", ostcStatute: "Haw. Rev. Stat. § 235-55" },
  IA: { statute: "Iowa Code § 422.5", ostcStatute: "Iowa Code § 422.8" },
  ID: { statute: "Idaho Code § 63-3024", ostcStatute: "Idaho Code § 63-3029" },
  IL: { statute: "35 ILCS 5/201", ostcStatute: "35 ILCS 5/601(b)(3)" },
  IN: { statute: "Ind. Code § 6-3-2-1", ostcStatute: "Ind. Code § 6-3-3-3" },
  KS: { statute: "K.S.A. § 79-32,110", ostcStatute: "K.S.A. § 79-32,111" },
  KY: { statute: "KRS § 141.020", ostcStatute: "KRS § 141.070" },
  LA: { statute: "La. R.S. § 47:32", ostcStatute: "La. R.S. § 47:33" },
  MA: { statute: "Mass. Gen. Laws ch. 62, § 4", ostcStatute: "Mass. Gen. Laws ch. 62, § 6(a)" },
  MD: { statute: "Md. Code Ann., Tax-Gen. § 10-105", ostcStatute: "Md. Code Ann., Tax-Gen. § 10-703" },
  ME: { statute: "36 M.R.S. § 5111", ostcStatute: "36 M.R.S. § 5217-A" },
  MI: { statute: "MCL § 206.51", ostcStatute: "MCL § 206.255" },
  MN: { statute: "Minn. Stat. § 290.06", ostcStatute: "Minn. Stat. § 290.06, subd. 22" },
  MO: { statute: "Mo. Rev. Stat. § 143.011", ostcStatute: "Mo. Rev. Stat. § 143.081" },
  MS: { statute: "Miss. Code Ann. § 27-7-5", ostcStatute: "Miss. Code Ann. § 27-7-77" },
  MT: { statute: "Mont. Code Ann. § 15-30-2103, § 15-30-2120 (SB 399)", ostcStatute: "Mont. Code Ann. § 15-30-2302" },
  NC: { statute: "N.C.G.S. § 105-153.7", ostcStatute: "N.C.G.S. § 105-153.9" },
  ND: { statute: "N.D.C.C. § 57-38-30.3", ostcStatute: "N.D.C.C. § 57-38-30.3(4)" },
  NE: { statute: "Neb. Rev. Stat. § 77-2715(1), § 77-2715.03", ostcStatute: "Neb. Rev. Stat. § 77-2730" },
  NH: { statute: "N.H. RSA ch. 77 (repealed after 2024; no broad personal income tax)" },
  NJ: { statute: "N.J.S.A. § 54A:2-1", ostcStatute: "N.J.S.A. § 54A:4-1" },
  NM: { statute: "N.M. Stat. Ann. § 7-2-7", ostcStatute: "N.M. Stat. Ann. § 7-2-13" },
  NV: { statute: "Nev. Const. art. 10, § 1 (no personal income tax)" },
  NY: { statute: "N.Y. Tax Law § 601", ostcStatute: "N.Y. Tax Law § 620" },
  OH: { statute: "Ohio Rev. Code § 5747.02", ostcStatute: "Ohio Rev. Code § 5747.05(B)" },
  OK: { statute: "68 O.S. § 2355", ostcStatute: "68 O.S. § 2357(B)" },
  OR: { statute: "ORS § 316.037", ostcStatute: "ORS § 316.082" },
  PA: { statute: "72 P.S. § 7302", ostcStatute: "72 P.S. § 7314" },
  RI: { statute: "R.I. Gen. Laws § 44-30-2.6", ostcStatute: "R.I. Gen. Laws § 44-30-18" },
  SC: { statute: "S.C. Code Ann. § 12-6-510", ostcStatute: "S.C. Code Ann. § 12-6-3400" },
  SD: { statute: "S.D. Codified Laws § 10-1 (no personal income tax)" },
  TN: { statute: "Tenn. Const. art. II, § 28 (no broad personal income tax)" },
  TX: { statute: "Tex. Const. art. VIII, § 24-a (no personal income tax)" },
  UT: { statute: "Utah Code Ann. § 59-10-104, § 59-10-1018", ostcStatute: "Utah Code Ann. § 59-10-1003" },
  VA: { statute: "Va. Code § 58.1-320", ostcStatute: "Va. Code § 58.1-332" },
  VT: { statute: "32 V.S.A. § 5822", ostcStatute: "32 V.S.A. § 5825" },
  WA: { statute: "Wash. Rev. Code § 82.87 (no broad personal income tax)", ostcStatute: "Wash. Rev. Code § 82.87.100(2)" },
  WI: { statute: "Wis. Stat. § 71.06", ostcStatute: "Wis. Stat. § 71.07(7)" },
  WV: { statute: "W. Va. Code § 11-21-4e", ostcStatute: "W. Va. Code § 11-21-20" },
  WY: { statute: "No broad personal income tax enacted (Wyo. Const. art. 15, § 18)" },
};

export function stateTaxStatutes(code: StateCode, taxYear?: number): StateTaxStatute | undefined {
  if (taxYear === 2026) {
    if (code === "CT") {
      return {
        ...STATE_TAX_STATUTES.CT,
        publication: "2026 Connecticut Income Tax Tables (https://portal.ct.gov/-/media/drs/forms/2026/income/2026-income-tax-tables.pdf)",
      };
    }
    if (code === "ME") {
      return {
        ...STATE_TAX_STATUTES.ME,
        statute: "36 M.R.S. §§ 5111, 5125(4)",
        wholeDollarPublication: "2026 Form 1040ES-ME, estimated tax worksheet lines 6a and 9 and revised tax rate schedules",
      };
    }
    if (code === "MT") {
      return {
        ...STATE_TAX_STATUTES.MT,
        statute: `${STATE_TAX_STATUTES.MT.statute}; HB 337`,
        wholeDollarPublication: "2026 Form 2, line 9 and page 15 ordinary income tax rate schedules",
      };
    }
  }
  if (code === "MT" && taxYear !== undefined && taxYear < 2024) {
    return { ...STATE_TAX_STATUTES.MT, statute: "Mont. Code Ann. § 15-30-2103" };
  }
  return code === "none" ? undefined : STATE_TAX_STATUTES[code];
}
