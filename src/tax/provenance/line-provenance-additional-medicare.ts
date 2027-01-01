import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { isRrtaOnlyW2, medicareTaxWithheldForW2, medicareWagesForW2 } from "../core/schemas-info-returns.js";
import { type Ctx, finish, includedW2Entries, trace } from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function line25c(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const math = makeLineMath(fed.roundingMode);
  const t = trace("25c", "Other forms (Form 8959 Part V Additional Medicare Tax withholding)");
  const entries = includedW2Entries(input);
  const wagesIds = entries.map(({ w2: w, index: i }) =>
    t.fact(
      `w2.${i + 1}.b5`,
      `W-2 #${i + 1}`,
      `input.w2s[${i}]`,
      medicareWagesForW2(w),
      isRrtaOnlyW2(w) ? "no Medicare wages (RRTA compensation only)" : "box 5 Medicare wages (box 1 if box 5 blank)",
    ),
  );
  const taxIds = entries.map(({ w2: w, index: i }) =>
    isRrtaOnlyW2(w) && w.box6MedicareWithheldCents > 0
      ? t.assume(
          `w2.${i + 1}.b6-excluded`,
          `W-2 #${i + 1} box 6 amount excluded -> $0`,
          "The W-2 reports RRTA compensation and no Medicare wages, so box 6 is not Medicare tax withheld",
          0,
        )
      : t.fact(`w2.${i + 1}.b6`, `W-2 #${i + 1}`, `input.w2s[${i}]`, w.box6MedicareWithheldCents, "box 6 Medicare tax withheld"),
  );
  const rrtaIds = entries.flatMap(({ w2: w, index: i }) =>
    (w.rrtaAdditionalMedicareWithheldCents ?? 0) > 0
      ? [
          t.fact(
            `w2.${i + 1}.rrta-addl-med`,
            `W-2 #${i + 1}`,
            `input.w2s[${i}]`,
            w.rrtaAdditionalMedicareWithheldCents,
            "RRTA Additional Medicare Tax withheld (box 14)",
          ),
        ]
      : [],
  );
  const wages = math.line(sumSafeCents(entries.map(({ w2 }) => medicareWagesForW2(w2))));
  const withheld = math.line(sumSafeCents(entries.map(({ w2 }) => medicareTaxWithheldForW2(w2))));
  const rrtaWithheld = math.line(sumSafeCents(entries.map(({ w2 }) => w2.rrtaAdditionalMedicareWithheldCents ?? 0)));
  const from: string[] = [];
  if (entries.length === 0) from.push(t.assume("no-w2", "No Form W-2 provided -> $0", "No Medicare wages or Medicare tax withheld", 0));
  const withheldStep = t.step(
    "medicare-withheld",
    "8959.part5.line19",
    "Form 8959 Part V line 19; W-2 box 6",
    "Medicare tax withheld total",
    entries.length === 0 ? [...from] : taxIds,
    withheld,
  );
  const wagesStep = t.step(
    "medicare-wages",
    "8959.part5.line20",
    "Form 8959 Part V line 20; W-2 box 5",
    "Medicare wages total",
    entries.length === 0 ? [...from] : wagesIds,
    wages,
  );
  const regular = math.applyRationalRate(wages, 145n, 10000n);
  const regularStep = t.step(
    "regular-medicare",
    "8959.part5.line21",
    "Form 8959 Part V line 21; IRC §3101(b)(1)",
    "Regular Medicare tax at 1.45% of Medicare wages (line 20)",
    [wagesStep],
    regular,
  );
  if (withheld === 0)
    from.push(
      t.assume(
        "no-medicare-withheld",
        "No Medicare tax withheld -> additional withholding $0",
        "Nothing was withheld to exceed the regular amount",
        0,
      ),
    );
  const additionalStep = t.step(
    "additional-withheld",
    "8959.part5.line22",
    "Form 8959 Part V line 22; IRC §3102(f)",
    "Additional Medicare Tax withheld is Medicare tax withheld (line 19) less regular Medicare tax (line 21)",
    [withheldStep, regularStep, ...from],
    withheld > 0 ? Math.max(0, sumSafeCents([withheld, -regular])) : 0,
  );
  const rrtaSteps =
    rrtaIds.length > 0
      ? [
          t.step(
            "rrta-additional-withheld",
            "8959.part5.line23",
            "Form 8959 Part V line 23; W-2 box 14",
            "Additional Medicare Tax withheld on RRTA compensation",
            rrtaIds,
            rrtaWithheld,
          ),
        ]
      : [];
  t.step(
    "to-1040-25c",
    "8959.part5.line24",
    "Form 8959 Part V line 24; Form 1040 line 25c",
    "Additional Medicare Tax withholding to Form 1040 line 25c is Form 8959 line 24 (line 22 plus any RRTA withholding)",
    [additionalStep, ...rrtaSteps],
    fed.additionalMedicareWithheldCents,
  );
  return finish(ctx, t);
}
