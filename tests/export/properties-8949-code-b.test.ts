import { expect, it } from "vitest";
import { checkDraft } from "../../formal/export/reconciliation/form1040-and-8949-checks.js";
import { form8949RowFields, mapForm8949Sheets, mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (value: string | undefined) => Number((value || "0").replaceAll(",", "").replace("(", "-").replace(")", ""));

it("reports corrected noncovered basis and retains only the wash loss in column (g)", () => {
  for (const [term, covered, box, line, part] of [
    ["short", true, "A", "line1b", 1],
    ["short", false, "B", "line2", 1],
    ["long", true, "D", "line8b", 2],
    ["long", false, "E", "line9", 2],
  ] as const) {
    for (const [correction, proceeds, reported, corrected, net, wash, gain] of [
      [{ adjustmentCode: "B", adjustmentCents: -3500000 }, 36200, 0, 35000, -35000, 0, 1200],
      [{ esppOrdinaryIncomeCents: 15000 }, 1100, 850, 1000, -150, 0, 100],
      [{ adjustmentCode: "BW", adjustmentCents: -9000 }, 900, 850, 1000, -90, 60, -40],
      [{ adjustmentCode: "B", adjustmentCents: -15000 }, 900, 850, 1000, -90, 60, -40],
      [{ adjustmentCode: "B", adjustmentCents: 20000 }, 1100, 1200, 1000, 200, 0, 100],
    ] as const) {
      const lot = {
        id: "stock",
        broker: "Broker",
        description: "Equity",
        source: "1099-b",
        term,
        covered,
        proceedsCents: proceeds * 100,
        costBasisCents: reported * 100,
        washSaleDisallowedCents: wash * 100,
        ...correction,
      } as const;
      for (const roundingMode of ["cents", "wholeDollar"] as const) {
        const draft = { taxYear: 2025 as const, roundingMode, capitalLots: [lot] };
        checkDraft(draft, `Box ${box} ${roundingMode}`);
        checkDraft({ ...draft, capitalLots: [{ ...lot, source: "crypto" }] }, `crypto ${term} ${roundingMode}`);
        const result = calculateReturn(draft);
        const sd = result.federal.scheduleD;
        const basis = covered ? reported : corrected;
        const adjustment = covered ? net : wash;
        expect(sd[`${term}TermBasisCents`]).toBe(basis * 100);
        expect(sd[`${term}TermAdjustmentsCents`]).toBe(adjustment * 100);
        expect(sd.combinedCapitalGainLossCents).toBe(gain * 100);
        const page = mapForm8949Sheets(draft, result).sheets[0]?.[`part${part}`];
        expect(page?.box).toBe(box);
        const row = form8949RowFields(part, 0);
        const fields = page?.fields.text ?? {};
        expect(fields[row.code]).toBe(wash ? "BW" : "B");
        expect([row.basis, row.adjustment, row.gainLoss].map((key) => dollars(fields[key]))).toEqual([basis, adjustment, gain]);
        const items = buildFilingPlan(draft, result).sections.find((section) => section.id === "capital_gains")!.items;
        const amount = (label: string) => items.find((item) => item.label === `Box ${box} ${label}`)?.amountCents;
        expect(amount("Cost basis")).toBe(sd[`${term}TermBasisCents`]);
        expect(amount("Form 8949 adjustments") ?? 0).toBe(sd[`${term}TermAdjustmentsCents`]);
        expect(amount("Net gain/(loss)")).toBe(gain * 100);
        const schedule = mapScheduleDFields(draft, result).text;
        expect((["Basis", "Adjustments", "GainLoss"] as const).map((col) => dollars(schedule[SCHEDULE_D_FIELDS[`${line}${col}`]]))).toEqual(
          [basis, adjustment, gain],
        );
      }
    }
  }
});
