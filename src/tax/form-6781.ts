import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { businessInvestorParamsFor } from "./core/params.js";
import type { Form6781Input } from "./core/schemas.js";

interface Form6781ContractRowResult {
  description: string;
  lossCents: number;
  gainCents: number;
}

export interface Form6781Result {
  contracts: Form6781ContractRowResult[];
  line2TotalLossCents: number;
  line2TotalGainCents: number;
  line3NetGainLossCents: number;
  line4Form1099BAdjustmentsCents: number;
  line5CombinedGainLossCents: number;
  line7NetGainLossCents: number;
  line8ShortTermGainLossCents: number;
  line9LongTermGainLossCents: number;
}

interface Form6781Evaluation {
  result: Form6781Result;
  warnings: EngineWarning[];
}

export function calculateForm6781(
  input: Form6781Input | undefined,
  params: ReturnTaxParams,
  math: LineMath,
): Form6781Evaluation | undefined {
  if (!input) return undefined;
  const hasContracts = input.contracts.length > 0;
  const directNetCents = math.line(input.netSection1256GainLossCents);
  const line4Form1099BAdjustmentsCents = math.line(input.form1099BAdjustmentsCents);
  const hasStraddleElection = input.mixedStraddleElection || input.straddleByStraddleElection || input.mixedStraddleAccountElection;
  if (!hasContracts && directNetCents === 0 && line4Form1099BAdjustmentsCents === 0 && !hasStraddleElection) return undefined;

  const contracts: Form6781ContractRowResult[] = hasContracts
    ? input.contracts.map((row) => ({
        description: row.description,
        lossCents: math.line(row.lossCents),
        gainCents: math.line(row.gainCents),
      }))
    : [
        {
          description: "Section 1256 contracts (Form 1099-B)",
          lossCents: directNetCents < 0 ? -directNetCents : 0,
          gainCents: Math.max(directNetCents, 0),
        },
      ];

  const line2TotalLossCents = sumSafeCents(contracts.map((row) => row.lossCents));
  const line2TotalGainCents = sumSafeCents(contracts.map((row) => row.gainCents));
  const line3NetGainLossCents = sumSafeCents([line2TotalGainCents, -line2TotalLossCents]);
  const line5CombinedGainLossCents = sumSafeCents([line3NetGainLossCents, line4Form1099BAdjustmentsCents]);
  const line7NetGainLossCents = line5CombinedGainLossCents;

  const s1256 = businessInvestorParamsFor(params.taxYear).section1256;
  const absNetCents = Math.abs(line7NetGainLossCents);
  const sign = line7NetGainLossCents < 0 ? -1 : 1;
  const stMagnitudeCents = math.applyRationalRate(absNetCents, s1256.shortTermRateNum, s1256.shortTermRateDen);
  const ltMagnitudeCents = sumSafeCents([absNetCents, -stMagnitudeCents]);
  const line8ShortTermGainLossCents = stMagnitudeCents === 0 ? 0 : sign * stMagnitudeCents;
  const line9LongTermGainLossCents = ltMagnitudeCents === 0 ? 0 : sign * ltMagnitudeCents;

  const warnings: EngineWarning[] = [];
  if (hasStraddleElection) {
    warnings.push({
      code: "FORM_6781_STRADDLE_ELECTION_UNSUPPORTED",
      message:
        "Form 6781 mixed straddle or straddle-by-straddle elections (Part II/III) are not modeled; prepare Form 6781 straddle reporting outside TaxHarness before filing.",
    });
  }

  return {
    result: {
      contracts,
      line2TotalLossCents,
      line2TotalGainCents,
      line3NetGainLossCents,
      line4Form1099BAdjustmentsCents,
      line5CombinedGainLossCents,
      line7NetGainLossCents,
      line8ShortTermGainLossCents,
      line9LongTermGainLossCents,
    },
    warnings,
  };
}
