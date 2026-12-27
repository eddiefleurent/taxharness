import { sumSafeCents } from "../core/money.js";
import { taxParamsFor } from "../core/params.js";
import type { TaxCalculationResult } from "../results.js";
import type { Ctx } from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";

export function addForm4137Tips1z(
  t: LineTrace,
  form4137: NonNullable<TaxCalculationResult["federal"]["form4137"]>,
  amountCents: number,
): string | undefined {
  if (amountCents === 0) return undefined;
  const facts: string[] = [];
  for (const o of form4137.owners) {
    if (o.unreportedTipsIncomeCents === 0) continue;
    const ownerLabel = o.owner === "spouse" ? "Spouse Form 4137" : "Form 4137";
    facts.push(
      t.fact(
        `f4137.${o.owner}.cash`,
        `${ownerLabel} cash tips`,
        "input.form4137",
        o.line1CashTipsReceivedCents,
        "line 1 cash tips received",
      ),
    );
    if (o.line2TipsReportedToEmployerCents > 0) {
      facts.push(
        t.fact(
          `f4137.${o.owner}.reported`,
          `${ownerLabel} reported tips`,
          "input.form4137",
          -o.line2TipsReportedToEmployerCents,
          "line 2 tips reported to employer",
        ),
      );
    }
    const allocated = sumSafeCents([o.line4TotalTipsCents, -o.line3UnreportedTipsCents]);
    if (allocated > 0) {
      facts.push(
        t.fact(`f4137.${o.owner}.allocated`, `${ownerLabel} allocated tips`, "input.form4137", allocated, "allocated tips added to line 4"),
      );
    }
  }
  return t.step(
    "form-4137-tips",
    "1040.1c.form-4137",
    "Form 1040 line 1c; Form 4137 line 4; IRC §3101",
    "Unreported tip income carried from Form 4137 line 4",
    facts,
    amountCents,
  );
}

function includedForm8919Entries(input: Ctx["input"]): Array<{ owner: "primary" | "spouse"; reasonCode: string; totalWagesCents: number }> {
  const form = input.form8919;
  if (!form) return [];
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const rows = (form.employers?.length ? form.employers : form.entries) ?? [];
  const singleton =
    form.totalWagesCents !== undefined && form.reasonCode !== undefined
      ? [
          {
            owner: form.owner === "spouse" ? ("spouse" as const) : ("primary" as const),
            reasonCode: form.reasonCode,
            totalWagesCents: form.totalWagesCents,
          },
        ]
      : [];
  const owners: Array<"primary" | "spouse"> = includesSpouse ? ["primary", "spouse"] : ["primary"];
  return owners.flatMap((owner) =>
    [...rows.filter((e) => (e.owner === "spouse" ? "spouse" : "primary") === owner), ...singleton.filter((e) => e.owner === owner)].map(
      (e) => ({ owner, reasonCode: e.reasonCode, totalWagesCents: e.totalWagesCents }),
    ),
  );
}

export function addForm8919Wages1z(t: LineTrace, input: Ctx["input"], amountCents: number): string | undefined {
  if (amountCents === 0) return undefined;
  const entries = includedForm8919Entries(input);
  const facts: string[] = [];
  entries.forEach((entry, index) => {
    if (entry.totalWagesCents === 0) return;
    const ownerPrefix = entry.owner === "spouse" ? "spouse, " : "";
    facts.push(
      t.fact(
        `f8919.${index + 1}`,
        `Form 8919 entry #${index + 1}`,
        "input.form8919",
        entry.totalWagesCents,
        `${ownerPrefix}reason code ${entry.reasonCode} wages`,
      ),
    );
  });
  const roundingCents = sumSafeCents([amountCents, -sumSafeCents(entries.map((entry) => entry.totalWagesCents))]);
  if (roundingCents !== 0) {
    facts.push(
      t.fact(
        "f8919.rounding",
        "Form 8919 whole-dollar rounding",
        "federal.form8919",
        roundingCents,
        "rounding adjustment to match Form 1040 line 1g",
      ),
    );
  }
  return t.step(
    "form-8919-wages",
    "1040.1g.form-8919",
    "Form 1040 line 1g; Form 8919 line 6; IRC §3101",
    "Uncollected social security and Medicare wages carried from Form 8919 line 6",
    facts,
    amountCents,
  );
}
