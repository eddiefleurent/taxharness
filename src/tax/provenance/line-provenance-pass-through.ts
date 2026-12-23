import { internationalProvenanceLines } from "../international-transfer-lines.js";
import { passThroughProvenanceLines } from "../pass-through-transfer-lines.js";
import { singleFactLine } from "./line-provenance-forms.js";
import type { Ctx } from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function buildPassThroughLines(ctx: Ctx): LineProvenance[] {
  return [...passThroughProvenanceLines(ctx.fed), ...internationalProvenanceLines(ctx.fed)].map((l) =>
    singleFactLine(ctx, l.scope, l.form, l.line, l.label, `${l.scope}.value`, l.citation, l.label, l.source, l.amountCents),
  );
}
