import { evalBox14NyRow } from "./bun_sync_box14_ny.js";
import { evalCapitalLotWithholdingRow } from "./bun_sync_capital_lot_withholding.js";
import { evalForm1040LinesRow } from "./bun_sync_form_1040_lines.js";
import { evalForm8962ParamsRow } from "./bun_sync_form_8962_params.js";
import { evalHealthGivingParamsRow } from "./bun_sync_health_giving_params.js";
import { evalInfoReturnTotalsRow } from "./bun_sync_info_return_totals.js";
import { evalParamIndexingRow } from "./bun_sync_param_indexing.js";
import { evalTierZeroRow } from "./bun_sync_tier_zero.js";
import { evalW2Box12EvidenceRow } from "./bun_sync_w2_box12_evidence.js";

export function runGraduatedC(extraForms) {
  return {
    box14Ny: (extraForms.box14Ny ?? []).map(evalBox14NyRow),
    capitalLotWithholding: (extraForms.capitalLotWithholding ?? []).map(evalCapitalLotWithholdingRow),
    form1040Lines: (extraForms.form1040Lines ?? []).map(evalForm1040LinesRow),
    form8962Params: (extraForms.form8962Params ?? []).map(evalForm8962ParamsRow),
    healthGivingParams: (extraForms.healthGivingParams ?? []).map(evalHealthGivingParamsRow),
    infoReturnTotals: (extraForms.infoReturnTotals ?? []).map(evalInfoReturnTotalsRow),
    paramIndexing: (extraForms.paramIndexing ?? []).map(evalParamIndexingRow),
    tierZero: (extraForms.tierZero ?? []).map(evalTierZeroRow),
    w2Box12Evidence: (extraForms.w2Box12Evidence ?? []).map(evalW2Box12EvidenceRow),
  };
}
