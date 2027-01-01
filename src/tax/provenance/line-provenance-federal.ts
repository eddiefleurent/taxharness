import type { CapitalLot, TaxReturnInput } from "../core/schemas.js";
import type { TaxCalculationResult } from "../results.js";
import {
  line1a,
  line2a,
  line3a,
  line8IfActive,
  line10IfActive,
  line19IfActive,
  line20,
  line26,
  line35aIfActive,
} from "./line-provenance-1040-extra.js";
import { line25c } from "./line-provenance-additional-medicare.js";
import { socialSecurityLine } from "./line-provenance-benefits.js";
import { buildForm8949AndScheduleD } from "./line-provenance-capital.js";
import { buildForm8582 } from "./line-provenance-f8582.js";
import {
  buildForm6251,
  buildForm8960And8959,
  buildForm8962,
  buildForm8995AndLine13,
  buildSchedule1AAndLine13b,
} from "./line-provenance-forms.js";
import { buildForm1116, buildForm4684And5695, buildForm8889, buildSupplementalFederalLines } from "./line-provenance-forms-extra.js";
import { line1z, line2b, line3b, line7, line9, line11, line12, line15, line16 } from "./line-provenance-income.js";
import { buildPassThroughLines } from "./line-provenance-pass-through.js";
import { balanceLine, line23, line25a, line25b, line25d, line33 } from "./line-provenance-payments.js";
import { buildOtherSchedules, buildSchedule1, buildSchedule2, buildSchedule3, buildScheduleB } from "./line-provenance-schedules.js";
import type { Ctx } from "./line-provenance-support.js";
import { line24 } from "./line-provenance-tax.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function buildFederalLines(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  chainedLots?: readonly CapitalLot[],
): LineProvenance[] {
  const ctx: Ctx = { input, fed: result.federal, final: new Map(), ...(chainedLots !== undefined ? { chainedLots } : {}) };
  const out: LineProvenance[] = [
    line1a(ctx),
    line1z(ctx),
    line2a(ctx),
    line2b(ctx),
    line3a(ctx),
    line3b(ctx),
    ...socialSecurityLine(ctx),
    line7(ctx),
    ...buildSchedule1(ctx),
    ...line8IfActive(ctx),
    line9(ctx),
    ...line10IfActive(ctx),
    line11(ctx),
    line12(ctx),
    ...buildForm8995AndLine13(ctx),
    ...buildSchedule1AAndLine13b(ctx),
    line15(ctx),
    line16(ctx),
    ...buildForm6251(ctx),
    ...line19IfActive(ctx),
  ];
  const sched3 = buildSchedule3(ctx);
  const sched2 = buildSchedule2(ctx);
  out.push(
    ...sched3,
    line20(ctx),
    ...sched2,
    ...buildForm8960And8959(ctx),
    ...buildForm1116(ctx),
    ...buildForm8962(ctx),
    ...buildForm8889(ctx),
    ...buildForm8582(ctx),
    ...buildForm4684And5695(ctx),
    ...buildSupplementalFederalLines(ctx),
    ...buildPassThroughLines(ctx),
    line23(ctx),
    line24(ctx),
    line25a(ctx),
    line25b(ctx),
    line25c(ctx),
    line25d(ctx),
    line26(ctx),
    line33(ctx),
    balanceLine(ctx, "34"),
    ...line35aIfActive(ctx),
    balanceLine(ctx, "37"),
    ...buildScheduleB(ctx),
    ...buildOtherSchedules(ctx),
    ...buildForm8949AndScheduleD(ctx),
  );
  return out;
}
