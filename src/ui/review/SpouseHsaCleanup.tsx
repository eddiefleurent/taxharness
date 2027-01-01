import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Button } from "../components/primitives.js";
import { clearSpouseHsaAmounts } from "./break-edits.js";

interface SpouseHsaCleanupProps {
  input: TaxReturnInputDraft;
  result?: TaxCalculationResult | null | undefined;
  onChange: (next: TaxReturnInputDraft) => void;
}

export function SpouseHsaCleanup({ input, result, onChange }: SpouseHsaCleanupProps) {
  if (!result?.warnings.some((warning) => warning.code === "SPOUSE_HSA_ON_NON_JOINT_RETURN")) return null;
  return (
    <div className="editor-actions">
      <p className="field-hint">Spouse HSA amounts saved on this return do not apply to this filing status.</p>
      <Button size="sm" variant="ghost" data-testid="breaks-hsa-clear-spouse" onClick={() => onChange(clearSpouseHsaAmounts(input))}>
        Remove spouse HSA amounts
      </Button>
    </div>
  );
}
