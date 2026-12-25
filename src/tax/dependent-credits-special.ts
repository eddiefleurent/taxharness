import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { FederalDependentCreditsInput, W2 } from "./core/schemas.js";
import { normalizeBox12Code } from "./core/schemas.js";

export const UNCOLLECTED_FICA_BOX12_CODES = ["A", "B", "M", "N"] as const;
const UNCOLLECTED_FICA_CODE_SET: ReadonlySet<string> = new Set(UNCOLLECTED_FICA_BOX12_CODES);

interface Schedule8812ExclusionLines {
  line2aCents: number;
  line2bCents: number;
  line2cCents: number;
  line2dCents: number;
  hasStructuredInputs: boolean;
}

export function schedule8812Exclusions(
  facts: FederalDependentCreditsInput,
  { line }: LineMath,
  form2555AddBackCents = 0,
  territoryAddBackCents = 0,
): Schedule8812ExclusionLines {
  const hasStructuredInputs =
    facts.puertoRicoExcludedIncomeCents !== undefined ||
    facts.form2555ExclusionCents !== undefined ||
    facts.form4563ExclusionCents !== undefined ||
    form2555AddBackCents > 0 ||
    territoryAddBackCents > 0;
  const rawLine2aCents = line(facts.puertoRicoExcludedIncomeCents ?? 0);
  const rawLine2cCents = line(facts.form4563ExclusionCents ?? 0);
  const extraTerritoryCents = Math.max(0, sumSafeCents([territoryAddBackCents, -rawLine2aCents, -rawLine2cCents]));
  const addExtraToLine2c = rawLine2cCents > 0 && rawLine2aCents === 0;
  const line2aCents = addExtraToLine2c ? rawLine2aCents : sumSafeCents([rawLine2aCents, extraTerritoryCents]);
  const line2bCents = Math.max(line(facts.form2555ExclusionCents ?? 0), form2555AddBackCents);
  const line2cCents = addExtraToLine2c ? sumSafeCents([rawLine2cCents, extraTerritoryCents]) : rawLine2cCents;
  const line2dCents = sumSafeCents([line2aCents, line2bCents, line2cCents]);
  return { line2aCents, line2bCents, line2cCents, line2dCents, hasStructuredInputs };
}

export function uncollectedFicaBox12Cents(w2s: readonly W2[]): number {
  return sumSafeCents(
    w2s.flatMap((w2) =>
      (w2.box12 ?? []).filter((entry) => UNCOLLECTED_FICA_CODE_SET.has(normalizeBox12Code(entry.code))).map((entry) => entry.amountCents),
    ),
  );
}

export function schedule8812UncollectedFicaAndRrtaCents(
  includedW2s: readonly W2[],
  { line }: LineMath,
): { uncollectedFicaCents: number; rrtaTier1TaxCents: number } {
  const uncollectedFicaCents = line(uncollectedFicaBox12Cents(includedW2s));
  const rrtaTier1TaxCents = line(sumSafeCents(includedW2s.map((w2) => w2.rrtaTier1TaxCents ?? 0)));
  return { uncollectedFicaCents, rrtaTier1TaxCents };
}
