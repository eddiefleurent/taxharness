import { buildCapitalLotContext } from "../capital-lot-context.js";
import { taxParamsFor } from "../core/params.js";
import type { CapitalLot, EquityCompPlan, TaxReturnInput } from "../core/schemas.js";
import {
  allocateForm8949Lots,
  FORM_8949_LONG_BOXES,
  FORM_8949_ROWS_PER_PAGE,
  FORM_8949_SHORT_BOXES,
  form8949Lots,
  sumColumns,
} from "../form-8949-allocation.js";
import { EQUITY_PLAN_LABEL } from "../section-83i.js";
import { homeSaleForm8949Lots } from "./home-sale-form-8949.js";
import { type Ctx, finish, formTrace, includedDivEntries } from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

const RSU_PLAN_RE = /\b(rsu|rsus|restricted\s*stock)\b/i;
const ESPP_PLAN_RE = /\bespp\b|(?:\bsec(?:tion|\.)?|§)\s*423\b/i;

export function equityPlansByLotId(input: Pick<TaxReturnInput, "equityCompFacts">): Map<string, Set<EquityCompPlan>> {
  const map = new Map<string, Set<EquityCompPlan>>();
  for (const fact of input.equityCompFacts) {
    const existing = map.get(fact.lotId);
    if (existing) existing.add(fact.plan);
    else map.set(fact.lotId, new Set([fact.plan]));
  }
  return map;
}

export function equityOrdinaryIncomeBasisLabel(
  lot: CapitalLot,
  baseLotId: string,
  plansByLotId: ReadonlyMap<string, ReadonlySet<EquityCompPlan>>,
): string {
  const plans = plansByLotId.get(baseLotId);
  if (plans && plans.size === 1) {
    const [plan] = plans;
    if (plan) return `${EQUITY_PLAN_LABEL[plan]} ordinary income added to basis (Form 8949 code B)`;
  }
  if (!plans || plans.size === 0) {
    const isRsu = RSU_PLAN_RE.test(lot.description);
    const isEspp = ESPP_PLAN_RE.test(lot.description);
    if (isRsu && !isEspp) return "RSU ordinary income added to basis (Form 8949 code B)";
    if (isEspp && !isRsu) return "ESPP ordinary income added to basis (Form 8949 code B)";
  }
  return "Equity comp ordinary income added to basis (Form 8949 code B)";
}

function passThroughBasisLot(term: "short" | "long", cents: number, taxYear: number): CapitalLot {
  return {
    id: `pass-through-basis-${term}`,
    source: "1099-b",
    broker: "Pass-through basis",
    description: "Pass-through excess distribution / loan repayment gain",
    term,
    covered: false,
    reportedOn1099B: false,
    dateAcquired: "Various",
    dateSold: `${taxYear}-12-31`,
    proceedsCents: cents,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
  };
}

function passThroughBasisSourceFor(fed: Ctx["fed"], term: "short" | "long"): string {
  const loanChar = term === "long" ? "capital_long" : "capital_short";
  const hasSCorp = (fed.form7203s ?? []).some(
    (r) =>
      (r.distributionGainCents > 0 && r.distributionGainTerm === term) ||
      r.loans.some((l) => l.line34RepaymentGainCents > 0 && l.repaymentGainCharacter === loanChar),
  );
  const hasPartnership = (fed.partnershipBases ?? []).some((r) => r.section731GainCents > 0 && r.section731GainTerm === term);
  return (
    [hasSCorp ? "input.sCorpBases" : "", hasPartnership ? "input.partnershipBases" : ""].filter(Boolean).join(", ") || "input.sCorpBases"
  );
}

export function buildForm8949AndScheduleD(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  const d = fed.scheduleD;
  const out: LineProvenance[] = [];
  const { rawLots, lotIndexById: originById } = buildCapitalLotContext(input.capitalLots);
  const resolveIndex = (lotId: string, fallback: number): number => {
    const baseId = lotId.replace(/#wash-\d+$/, "");
    const idx = originById.get(baseId) ?? originById.get(lotId) ?? fallback;
    return Math.max(0, Math.min(idx, Math.max(0, input.capitalLots.length - 1)));
  };

  const part1Steps: string[] = [];
  const part2Steps: string[] = [];

  const passThroughLots: CapitalLot[] = [
    ...((d.passThroughBasisShortTermGainCents ?? 0) > 0
      ? [passThroughBasisLot("short", d.passThroughBasisShortTermGainCents ?? 0, input.taxYear)]
      : []),
    ...((d.passThroughBasisLongTermGainCents ?? 0) > 0
      ? [passThroughBasisLot("long", d.passThroughBasisLongTermGainCents ?? 0, input.taxYear)]
      : []),
  ];
  const passThroughLotSet = new Set<CapitalLot>(passThroughLots);
  const homeSaleRows = homeSaleForm8949Lots(input, d, fed.individualBreaks?.homeSale);
  const homeSaleLotSet = new Set<CapitalLot>(homeSaleRows);

  if (input.capitalLots.length > 0 || passThroughLots.length > 0 || homeSaleRows.length > 0) {
    const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
    const includedInput = { ...input, capitalLots: rawLots.filter((lot) => includesSpouse || lot.owner !== "spouse") };
    const allocated = allocateForm8949Lots(
      [...form8949Lots(includedInput, fed.roundingMode), ...passThroughLots, ...homeSaleRows],
      fed.roundingMode,
    );
    for (const [part, boxes, stepSink] of [
      ["I", FORM_8949_SHORT_BOXES, part1Steps],
      ["II", FORM_8949_LONG_BOXES, part2Steps],
    ] as const) {
      let pageIndex = 0;
      for (const box of boxes) {
        const boxEntries = allocated.filter((entry) => entry.box === box);
        for (let start = 0; start < boxEntries.length; start += FORM_8949_ROWS_PER_PAGE) {
          const entries = boxEntries.slice(start, start + FORM_8949_ROWS_PER_PAGE);
          const totals = sumColumns(entries.map(({ amount }) => amount));
          const pageLine = `Page ${pageIndex + 1} · Part ${part} · Box ${box}`;
          const label = `${pageLine} total gain or loss`;
          const scope = `f8949.${part}.${pageIndex + 1}.${box}`;
          const t = formTrace(scope, "Form 8949", pageLine, label);
          const facts = entries.map((entry, rowIdx) => {
            if (passThroughLotSet.has(entry.lot)) {
              const source = passThroughBasisSourceFor(fed, entry.lot.term);
              return t.fact(
                `lot.${rowIdx + 1}`,
                "Pass-through excess distribution / loan repayment gain",
                source,
                entry.amount.gainLossCents,
                `Part ${part} Box ${box} gain (IRC §731(a) / §1368(b)(2) / §1367(b)(2))`,
              );
            }
            if (homeSaleLotSet.has(entry.lot)) {
              return t.fact(
                `lot.${rowIdx + 1}`,
                "Sale of main home (Sec. 121)",
                "input.homeSale",
                entry.amount.gainLossCents,
                `Part ${part} Box ${box} main home sale gain after IRC §121 exclusion (Form 8949 Code H)`,
              );
            }
            const origIdx = resolveIndex(entry.lot.id, entry.lotIndex);
            return t.fact(
              `lot.${rowIdx + 1}`,
              `Capital lot #${origIdx + 1}`,
              `input.capitalLots[${origIdx}]`,
              entry.amount.gainLossCents,
              `Part ${part} Box ${box} gain or (loss)`,
            );
          });
          const stepId = t.step(
            "page-total",
            `f8949.part${part}.box${box}`,
            `Form 8949 Part ${part} Box ${box}; IRC §1001`,
            `Sum Form 8949 Part ${part} Box ${box} lots on page ${pageIndex + 1}`,
            facts,
            totals.gainLossCents,
          );
          stepSink.push(stepId);
          out.push(finish(ctx, t));
          pageIndex += 1;
        }
      }
    }
  }

  const t7 = formTrace("schedD", "Schedule D", "7", "Net short-term capital gain/(loss)");
  const stFrom = [...part1Steps];
  if (input.k1ShortTermCapitalGainCents !== 0) {
    stFrom.push(t7.fact("k1-st", "K-1 short-term capital gain", "input.k1ShortTermCapitalGainCents", input.k1ShortTermCapitalGainCents));
  }
  if (input.priorShortTermLossCarryforwardCents !== 0) {
    stFrom.push(
      t7.fact(
        "carry-st",
        "Short-term capital loss carryforward",
        "input.priorShortTermLossCarryforwardCents",
        -input.priorShortTermLossCarryforwardCents,
      ),
    );
  }
  if (stFrom.length === 0) {
    stFrom.push(t7.assume("no-st", "No short-term capital transactions -> $0", "No short-term Schedule D items reported", 0));
  }
  const stStep = t7.step(
    "net-short",
    "schedule-d.7",
    "Schedule D line 7; Form 8949 Part I; IRC §1222",
    "Net short-term capital gain or (loss)",
    stFrom,
    d.netShortTermGainLossCents,
  );
  out.push(finish(ctx, t7));

  const t15 = formTrace("schedD", "Schedule D", "15", "Net long-term capital gain/(loss)");
  const ltFrom = [...part2Steps];
  for (const { div: f, index: i } of includedDivEntries(input)) {
    if (f.box2aCapitalGainDistCents !== 0) {
      ltFrom.push(
        t15.fact(
          `div.${i + 1}.cgdist`,
          `1099-DIV #${i + 1}`,
          `input.form1099Divs[${i}]`,
          f.box2aCapitalGainDistCents,
          "box 2a capital gain distributions",
        ),
      );
    }
  }
  if (input.k1LongTermCapitalGainCents !== 0) {
    ltFrom.push(t15.fact("k1-lt", "K-1 long-term capital gain", "input.k1LongTermCapitalGainCents", input.k1LongTermCapitalGainCents));
  }
  if (input.form4797Section1231GainCents !== 0) {
    ltFrom.push(t15.fact("f4797", "Form 4797 section 1231 gain", "input.form4797Section1231GainCents", input.form4797Section1231GainCents));
  }
  if (input.priorLongTermLossCarryforwardCents !== 0) {
    ltFrom.push(
      t15.fact(
        "carry-lt",
        "Long-term capital loss carryforward",
        "input.priorLongTermLossCarryforwardCents",
        -input.priorLongTermLossCarryforwardCents,
      ),
    );
  }
  if (ltFrom.length === 0) {
    ltFrom.push(t15.assume("no-lt", "No long-term capital transactions -> $0", "No long-term Schedule D items reported", 0));
  }
  const ltStep = t15.step(
    "net-long",
    "schedule-d.15",
    "Schedule D line 15; Form 8949 Part II; IRC §1222",
    "Net long-term capital gain or (loss)",
    ltFrom,
    d.netLongTermGainLossCents,
  );
  out.push(finish(ctx, t15));

  if ((d.rate28GainCents ?? 0) > 0) {
    const t18 = formTrace("schedD", "Schedule D", "18", "28% rate gain (section 1202 / collectibles)");
    t18.step("rate28", "schedule-d.18", "Schedule D line 18; IRC §1(h)(4)", "28% rate gain", [ltStep], d.rate28GainCents ?? 0);
    out.push(finish(ctx, t18));
  }

  const tCf = formTrace("schedD", "Schedule D", "Carryfwd", "Capital loss carryforward to next year");
  const cfFrom =
    d.capitalLossCarryforwardCents > 0
      ? [stStep, ltStep]
      : [
          stStep,
          ltStep,
          tCf.assume(
            "no-carryfwd",
            "No excess capital loss to carry forward -> $0",
            "Combined capital loss does not exceed the annual limit",
            0,
          ),
        ];
  tCf.step(
    "carryfwd",
    "schedule-d.carryfwd",
    "Schedule D Capital Loss Carryover Worksheet; IRC §1212(b)",
    "Capital loss carryforward to next tax year",
    cfFrom,
    d.capitalLossCarryforwardCents,
  );
  out.push(finish(ctx, tCf));

  return out;
}
