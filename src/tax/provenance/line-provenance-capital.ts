import { partitionForm8949 } from "../form-8949-allocation.js";
import { type Ctx, finish, formTrace, includedDivEntries } from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function buildForm8949AndScheduleD(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  const d = fed.scheduleD;
  const out: LineProvenance[] = [];
  const originById = new Map<string, number>();
  input.capitalLots.forEach((lot, i) => {
    if (!originById.has(lot.id)) originById.set(lot.id, i);
  });
  const resolveIndex = (lotId: string, fallback: number): number => {
    const baseId = lotId.replace(/#wash-\d+$/, "");
    const idx = originById.get(baseId) ?? originById.get(lotId) ?? fallback;
    return Math.max(0, Math.min(idx, Math.max(0, input.capitalLots.length - 1)));
  };

  const part1Steps: string[] = [];
  const part2Steps: string[] = [];

  if (input.capitalLots.length > 0) {
    const { short, long } = partitionForm8949(input, fed.roundingMode);
    for (const [part, pages, stepSink] of [
      ["I", short, part1Steps],
      ["II", long, part2Steps],
    ] as const) {
      pages.forEach(({ box, entries, totals }, index) => {
        const pageLine = `Page ${index + 1} · Part ${part} · Box ${box}`;
        const label = `${pageLine} total gain or loss`;
        const scope = `f8949.${part}.${index + 1}.${box}`;
        const t = formTrace(scope, "Form 8949", pageLine, label);
        const facts = entries.map((entry, rowIdx) => {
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
          `Sum Form 8949 Part ${part} Box ${box} lots on page ${index + 1}`,
          facts,
          totals.gainLossCents,
        );
        stepSink.push(stepId);
        out.push(finish(ctx, t));
      });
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
