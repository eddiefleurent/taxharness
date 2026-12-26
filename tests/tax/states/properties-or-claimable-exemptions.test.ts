import { describe, expect, it } from "vitest";
import { mapOr40Fields, OR_40_FIELDS } from "../../../src/export/states/or-field-map.js";
import { mapOr40NFields, mapOr40PFields, OR_40N_FIELDS, OR_40P_FIELDS } from "../../../src/export/states/pynr-or-field-maps.js";
import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";

describe("Oregon regular exemptions for filers claimable as dependents", () => {
  it.each([
    ["full_year", 25_600],
    ["part_year", 12_800],
    ["nonresident", 12_800],
  ] as const)("removes only the eligible personal credit on switching to claimable (%s)", (residency, credit) => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      primaryAge: 18,
      state: "OR",
      w2s: [{ id: "w", employer: "Example", owner: "primary", state: "OR", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 }],
      ...(residency === "full_year" ? {} : { partYearStates: [{ state: "OR", residency, apportionmentRatio: 0.5 }] }),
    };
    const calculate = (primaryClaimable: boolean) => {
      const draft = { ...input, primaryClaimable };
      const result = calculateReturn(draft);
      const state = result.stateReturns?.[0] ?? result.state;
      const entry = input.partYearStates?.[0];
      const mapped =
        residency === "full_year"
          ? mapOr40Fields(draft, state, result)
          : residency === "part_year"
            ? mapOr40PFields(draft, state, result, entry)
            : mapOr40NFields(draft, state, result, entry);
      const fields = residency === "full_year" ? OR_40_FIELDS : residency === "part_year" ? OR_40P_FIELDS : OR_40N_FIELDS;
      const self = "exemptionSelfCount" in fields ? fields.exemptionSelfCount : fields.exemptionSelf;
      const total = "exemptionTotalCount" in fields ? fields.exemptionTotalCount : fields.exemptionTotal;
      return {
        credit: state.lines.find((row) => row.label.endsWith("Oregon exemption credit"))?.amountCents,
        self: mapped.text[self],
        total: mapped.text[total],
        claimable: mapped.checkboxes?.[fields.claimableSelfCheckbox],
        checked: mapped.checkboxes?.[fields.regularSelfCheckbox],
      };
    };
    expect(calculate(false)).toEqual({ credit, self: "1", total: "1", claimable: false, checked: true });
    expect(calculate(true)).toEqual({ credit: 0, self: "0", total: "0", claimable: true, checked: false });
  });

  it("retains the primary exemption when only the spouse is claimable", () => {
    const input: TaxReturnInputDraft = { taxYear: 2025, state: "OR", filingStatus: "mfj", spouseClaimable: true };
    const result = calculateReturn(input);
    const mapped = mapOr40Fields(input, result.state, result);
    expect(result.state.lines.find((row) => row.line === "25")?.amountCents).toBe(25_600);
    expect(mapped.text[OR_40_FIELDS.exemptionTotalCount]).toBe("1");
    expect(mapped.text[OR_40_FIELDS.exemptionSpouseCount]).toBe("0");
    expect(mapped.checkboxes?.[OR_40_FIELDS.regularSelfCheckbox]).toBe(true);
    expect(mapped.checkboxes?.[OR_40_FIELDS.regularSpouseCheckbox]).toBe(false);
    expect(mapped.checkboxes?.[OR_40_FIELDS.claimableSpouseCheckbox]).toBe(true);
  });
});
