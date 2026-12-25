import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { rateToRational, roundRationalHalfUpToCents, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { applyMillionths } from "../brackets.js";

const IA_LOCAL_SURTAX_WARNING: EngineWarning = {
  code: "IA_LOCAL_SURTAX_NOT_INCLUDED",
  message:
    "Iowa school district and EMS surtax (IA 1040 line 19) is not included. Set iaSchoolDistrictSurtaxRate (e.g. 0.05 for 5%, or 0 if your district has no surtax) to calculate it.",
};

interface IaLocalSurtaxResult {
  configured: boolean;
  localTaxCents: number;
  label: string;
  warnings: EngineWarning[];
}

export function calculateIaLocalSurtax(input: TaxReturnInput, stateTaxAfterCreditsCents: number, math: LineMath): IaLocalSurtaxResult {
  const baseCents = Math.max(0, stateTaxAfterCreditsCents);
  const configured = input.iaSchoolDistrictSurtaxRate !== undefined || input.iaEmsSurtaxRate !== undefined;
  if (!configured) {
    return {
      configured: false,
      localTaxCents: 0,
      label: "Iowa school district / EMS surtax",
      warnings: baseCents > 0 ? [IA_LOCAL_SURTAX_WARNING] : [],
    };
  }
  const schoolRate =
    input.iaSchoolDistrictSurtaxRate !== undefined && input.iaSchoolDistrictSurtaxRate > 0
      ? rateToRational(input.iaSchoolDistrictSurtaxRate)
      : undefined;
  const emsRate = input.iaEmsSurtaxRate !== undefined && input.iaEmsSurtaxRate > 0 ? rateToRational(input.iaEmsSurtaxRate) : undefined;
  const schoolMillionths = schoolRate ? roundRationalHalfUpToCents(schoolRate.num * 1_000_000n, schoolRate.den) : 0;
  const emsMillionths = emsRate ? roundRationalHalfUpToCents(emsRate.num * 1_000_000n, emsRate.den) : 0;
  const totalMillionths = sumSafeCents([schoolMillionths, emsMillionths]);
  const localTaxCents = baseCents > 0 && totalMillionths > 0 ? applyMillionths(baseCents, totalMillionths, math) : 0;
  const pct = (totalMillionths / 10_000).toFixed(2);
  const district = input.iaSchoolDistrictCode ? `district ${input.iaSchoolDistrictCode}, ` : "";
  return { configured: true, localTaxCents, label: `Iowa school district / EMS surtax (${district}${pct}%)`, warnings: [] };
}
