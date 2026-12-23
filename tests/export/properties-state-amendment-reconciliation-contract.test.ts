import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertStateAmendmentVectorCoverage,
  buildStateAmendmentContractContext,
  STATE_AMENDMENT_CONTRACTS,
  STATE_AMENDMENT_PDF_VECTORS,
  type StateAmendmentContractContext,
  verifyStateAmendmentContractReadback,
} from "../../formal/export/check-export-reconciliation.js";
import { OFFICIAL_STATE_AMENDMENT_CODES } from "../../src/export/amendments/state-amendment-packet.js";
import { planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { RESIDENT_AMENDMENT_LINE_SUMS, verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { STATE_AMENDMENT_REGISTRY } from "../../src/export/filing-plan-state-amendments.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const loadTemplate = async (key: string): Promise<Uint8Array | undefined> => {
  const filePath = resolve(FORMS_DIR, `${key}.pdf`);
  return existsSync(filePath) ? readFileSync(filePath) : undefined;
};

const TARGET_14_STATES = ["MA", "VA", "GA", "OR", "IN", "OH", "MI", "CO", "AZ", "MN", "WI", "IA", "KS", "KY"] as const;
const MIGRATED_13_STATES = ["LA", "AL", "AR", "UT", "ID", "HI", "NE", "MT", "DE", "DC", "VT", "RI", "ND"] as const;
const TARGET_27_STATES = [...TARGET_14_STATES, ...MIGRATED_13_STATES] as const;
const SETTLEMENT_NETTING_9_STATES = ["AL", "AR", "UT", "ID", "NE", "MT", "DE", "DC", "RI"] as const;

const SETTLEMENT_TAMPER_TARGETS: Record<(typeof TARGET_27_STATES)[number], { templateKey: string; field: string }> = {
  MA: { templateKey: "ma_form1", field: "line 55. Tax Due. Subtract line 51 from line 37. Pay in full online at mass.gov/masstaxconnect" },
  VA: { templateKey: "va_760", field: "35. Amount You Owe" },
  GA: { templateKey: "ga_500x", field: "L38" },
  OR: { templateKey: "or_40", field: "or-40-p6-1b" },
  IN: { templateKey: "in_it40", field: "Line 26" },
  OH: { templateKey: "oh_it1040", field: "L22" },
  MI: { templateKey: "mi_1040", field: "Line 36" },
  CO: { templateKey: "co_0104x", field: "Form Question 59" },
  AZ: { templateKey: "az_140x", field: "53" },
  MN: { templateKey: "mn_m1x", field: "29" },
  WI: { templateKey: "wi_form1", field: "45" },
  IA: { templateKey: "ia_1040", field: "37 TOTAL AMOUNT DUE. ADD lines 34, 35 and 36" },
  KS: { templateKey: "ks_k40", field: "32 amount you owe, add lines 28 - 31 and any entries on lines 35 - 42" },
  KY: { templateKey: "ky_740", field: "740Line36" },
  LA: { templateKey: "la_it540", field: "TTLDUE" },
  AL: { templateKey: "al_40", field: "AMTOWE" },
  AR: { templateKey: "ar_ar1000f", field: "F_NR-3-17" },
  UT: { templateKey: "ut_tc40", field: "40 Line 41" },
  ID: { templateKey: "id_40", field: "AmendL61" },
  HI: { templateKey: "hi_n11", field: "48" },
  NE: { templateKey: "ne_1040n", field: "59" },
  MT: { templateKey: "mt_form2", field: "Page 1 Line 22" },
  DE: { templateKey: "de_pit_res", field: "ln58ColB" },
  DC: { templateKey: "dc_d40", field: "TOTAL AMOUNT DUE" },
  VT: { templateKey: "vt_in111", field: "Line32" },
  RI: { templateKey: "ri_ri1040", field: "topmostSubform[0].Page2[0].TotalAmountDue[0]" },
  ND: { templateKey: "nd_nd1", field: "Line 36" },
};

const STATUS_TAMPER_TARGETS: Record<
  (typeof TARGET_27_STATES)[number],
  { templateKey: string; kind: "checkbox" | "radio" | "text"; field: string }
> = {
  MA: { templateKey: "ma_form1", kind: "checkbox", field: "Amended return" },
  VA: { templateKey: "va_760", kind: "checkbox", field: "Amended Return" },
  GA: { templateKey: "ga_500x", kind: "text", field: "EXPLANATION_OF_CHANGES" },
  OR: { templateKey: "or_40", kind: "checkbox", field: "or-40-p1-2" },
  IN: { templateKey: "in_it40", kind: "checkbox", field: "Amending" },
  OH: { templateKey: "oh_it1040", kind: "checkbox", field: "CHK_AMD" },
  MI: { templateKey: "mi_1040", kind: "checkbox", field: "Amended Return Checkbox" },
  CO: { templateKey: "co_0104x", kind: "radio", field: "RadioButton5" },
  AZ: { templateKey: "az_140x", kind: "radio", field: "rdoFS" },
  MN: { templateKey: "mn_m1x", kind: "checkbox", field: "Other explain on back page" },
  WI: { templateKey: "wi_form1", kind: "checkbox", field: "amended" },
  IA: { templateKey: "ia_1040", kind: "checkbox", field: "Check the box if - Amended return" },
  KS: { templateKey: "ks_k40", kind: "checkbox", field: "amended return - amended federal tax return" },
  KY: { templateKey: "ky_740", kind: "checkbox", field: "AmendedCheckbox" },
  LA: { templateKey: "la_it540", kind: "checkbox", field: "AMMEND" },
  AL: { templateKey: "al_40", kind: "checkbox", field: "CHKAMENDED" },
  AR: { templateKey: "ar_ar1000f", kind: "checkbox", field: "F_NR-1-3" },
  UT: { templateKey: "ut_tc40", kind: "text", field: "40 Amended box" },
  ID: { templateKey: "id_40", kind: "checkbox", field: "AmendedRtn" },
  HI: { templateKey: "hi_n11", kind: "checkbox", field: "amended_box" },
  NE: { templateKey: "ne_1040n", kind: "checkbox", field: "Amended Return" },
  MT: { templateKey: "mt_form2", kind: "checkbox", field: "Amended Return Designation" },
  DE: { templateKey: "de_pit_res", kind: "checkbox", field: "amendedChk" },
  DC: { templateKey: "dc_d40", kind: "checkbox", field: "AMENDED" },
  VT: { templateKey: "vt_in111", kind: "checkbox", field: "Amended" },
  RI: { templateKey: "ri_ri1040", kind: "checkbox", field: "topmostSubform[0].Page1[0].AmendedReturn[0]" },
  ND: { templateKey: "nd_nd1", kind: "checkbox", field: "general" },
};

function cloneReadback(ctx: StateAmendmentContractContext): StateAmendmentContractContext["readbackByTemplate"] {
  return Object.fromEntries(
    Object.entries(ctx.readbackByTemplate).map(([k, v]) => [
      k,
      {
        text: { ...v.text },
        checkboxes: Object.fromEntries(Object.entries(v.checkboxes).map(([ck, cv]) => [ck, { ...cv }])),
        radios: { ...v.radios },
      },
    ]),
  );
}

const allContractTemplatesInstalled =
  existsSync(resolve(FORMS_DIR, "f1040x.pdf")) &&
  STATE_AMENDMENT_CONTRACTS.every((contract) =>
    [...contract.expectedTemplates, ...(contract.extraStateTemplates ?? [])].every((key) =>
      existsSync(resolve(FORMS_DIR, "states", `${key}.pdf`)),
    ),
  );

describe("declarative state amendment reconciliation contract coverage", () => {
  it("enumerates all official non-worksheet-only states and excludes worksheet-only states", () => {
    const expectedOfficial = STATE_AMENDMENT_REGISTRY.filter((rule) => rule.filingMode !== "worksheet_only").map((rule) => rule.code);
    const worksheetOnly = STATE_AMENDMENT_REGISTRY.filter((rule) => rule.filingMode === "worksheet_only").map((rule) => rule.code);
    expect(OFFICIAL_STATE_AMENDMENT_CODES).toEqual(expectedOfficial);
    expect(OFFICIAL_STATE_AMENDMENT_CODES).toContain("MA");
    expect(OFFICIAL_STATE_AMENDMENT_CODES).toContain("VA");
    for (const code of worksheetOnly) {
      expect(OFFICIAL_STATE_AMENDMENT_CODES).not.toContain(code);
    }
  });

  it("registers declarative contracts for all 27 target states with multi-profile coverage", () => {
    expect(STATE_AMENDMENT_CONTRACTS.map((c) => c.stateCode)).toEqual([...TARGET_27_STATES]);
    for (const contract of STATE_AMENDMENT_CONTRACTS) {
      expect(contract.profiles).toContain("balance_due");
      expect(contract.profiles).toContain("refund_increase");
      expect(contract.expectedPageCount).toBeGreaterThan(1);
    }
    const creditStates = STATE_AMENDMENT_CONTRACTS.filter((c) => c.profiles.includes("refundable_credit")).map((c) => c.stateCode);
    expect(creditStates).toEqual(["MA", "VA", "OR", "MI", "CO", "MN", "IA", "KS"]);
    const stateOnlyStates = STATE_AMENDMENT_CONTRACTS.filter((c) => c.profiles.includes("state_only")).map((c) => c.stateCode);
    expect(stateOnlyStates).toEqual(["UT", "ID", "NE", "MT", "DE"]);
  });

  it("defines RESIDENT_AMENDMENT_LINE_SUMS for all 9 settlement-netting states in the 13-state batch", () => {
    for (const code of SETTLEMENT_NETTING_9_STATES) {
      expect(RESIDENT_AMENDMENT_LINE_SUMS[code].length).toBeGreaterThanOrEqual(3);
    }
  });

  it("throws a coverage drift error whenever any official state amendment entry is removed or uses an ad-hoc vector", () => {
    expect(() => assertStateAmendmentVectorCoverage(STATE_AMENDMENT_PDF_VECTORS)).not.toThrow();
    for (const code of OFFICIAL_STATE_AMENDMENT_CODES) {
      const reduced = STATE_AMENDMENT_PDF_VECTORS.filter((v) => v.stateCode !== code);
      expect(() => assertStateAmendmentVectorCoverage(reduced), `removing ${code} must fail coverage`).toThrow(
        /export reconciliation coverage drift/,
      );
    }
    for (const code of TARGET_27_STATES) {
      const downgraded = STATE_AMENDMENT_PDF_VECTORS.map((v) => (v.stateCode === code ? { ...v, contractVerified: false } : v));
      expect(() => assertStateAmendmentVectorCoverage(downgraded), `ad-hoc vector for ${code} must fail coverage`).toThrow(
        /export reconciliation coverage drift/,
      );
    }
  });
});

describe.skipIf(!allContractTemplatesInstalled && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
  "27-state amendment contract mutation detection",
  () => {
    for (const code of TARGET_27_STATES) {
      it(`${code} rejects $1 settlement error, missing required field, and extra PDF page`, async () => {
        const contract = STATE_AMENDMENT_CONTRACTS.find((c) => c.stateCode === code);
        if (!contract) throw new Error(`missing contract for ${code}`);
        const ctx = await buildStateAmendmentContractContext(contract, "balance_due", loadTemplate);

        expect(verifyStateAmendmentContractReadback(contract, ctx)).toBeGreaterThan(10);

        const settleTarget = SETTLEMENT_TAMPER_TARGETS[code];
        const settleRb = cloneReadback(ctx);
        const settleEntry = settleRb[settleTarget.templateKey];
        if (!settleEntry) throw new Error(`missing readback entry for ${settleTarget.templateKey}`);
        const origVal = Number(settleEntry.text[settleTarget.field] ?? "0");
        settleEntry.text[settleTarget.field] = String(origVal + 1);
        const settleCtx: StateAmendmentContractContext = { ...ctx, readbackByTemplate: settleRb };
        expect(() => contract.verifySettlement(settleCtx)).toThrow();
        expect(() => verifyStateAmendmentContractReadback(contract, settleCtx)).toThrow();

        const statusTarget = STATUS_TAMPER_TARGETS[code];
        const statusRb = cloneReadback(ctx);
        const statusEntry = statusRb[statusTarget.templateKey];
        if (!statusEntry) throw new Error(`missing readback entry for ${statusTarget.templateKey}`);
        if (statusTarget.kind === "checkbox") {
          statusEntry.checkboxes[statusTarget.field] = { checked: false, exportValue: "Off" };
        } else if (statusTarget.kind === "radio") {
          statusEntry.radios[statusTarget.field] = "";
        } else {
          statusEntry.text[statusTarget.field] = "";
        }
        const statusCtx: StateAmendmentContractContext = { ...ctx, readbackByTemplate: statusRb };
        expect(() => contract.verifyStatusFields(statusCtx)).toThrow();
        expect(() => verifyStateAmendmentContractReadback(contract, statusCtx)).toThrow();

        const extraSpCtx: StateAmendmentContractContext = { ...ctx, sp: { ...ctx.sp, pageCount: ctx.sp.pageCount + 1 } };
        expect(() => verifyStateAmendmentContractReadback(contract, extraSpCtx)).toThrow(/sp\.pageCount/);

        ctx.doc.addPage();
        expect(() => verifyStateAmendmentContractReadback(contract, ctx)).toThrow(/doc\.getPageCount/);
      }, 30_000);
    }

    for (const code of MIGRATED_13_STATES) {
      it(`${code} verifies all non-balance_due profiles with >10 checks and enforces export-time line sums`, async () => {
        const contract = STATE_AMENDMENT_CONTRACTS.find((c) => c.stateCode === code);
        if (!contract) throw new Error(`missing contract for ${code}`);
        for (const profile of contract.profiles) {
          if (profile === "balance_due") continue;
          const ctx = await buildStateAmendmentContractContext(contract, profile, loadTemplate);
          expect(verifyStateAmendmentContractReadback(contract, ctx)).toBeGreaterThan(10);
          if ((SETTLEMENT_NETTING_9_STATES as readonly string[]).includes(code) && profile === "refund_increase") {
            const entries = planStateAmendmentEntries({
              code: ctx.stateCode,
              input: ctx.corrected,
              beforeState: ctx.before.state,
              before: ctx.before,
              afterState: ctx.after.state,
              after: ctx.after,
              stateReport: ctx.reportState,
              report: ctx.packet.report,
              amendInput: {
                isAmended: true,
                priorPaidCents: ctx.settlement.priorPaidCents,
                priorOverpaymentCents: ctx.settlement.priorOverpaymentCents,
                explanation: ctx.packet.report.explanation,
              },
            });
            const entry = entries?.[0];
            if (!entry) throw new Error(`missing planned entry for ${code}`);
            expect(entry.reconcileLineSums?.length ?? 0).toBeGreaterThanOrEqual(3);
            expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
            const firstTermField = entry.reconcileLineSums?.[0]?.left[0]?.field;
            if (!firstTermField) throw new Error(`missing line-sum field for ${code}`);
            const tamperedValues = {
              ...entry.values,
              text: { ...entry.values.text, [firstTermField]: String(Number(entry.values.text[firstTermField] ?? "0") + 1) },
            };
            const lineSumOnlyEntry = { ...entry, reconcileFields: [], reconcileCheckboxes: [], reconcileRadios: [] };
            expect(verifyReconciliation(lineSumOnlyEntry, tamperedValues)).toMatch(/line-sum check/);
          }
        }
      }, 30_000);
    }

    it("MI refundable_credit profile reconciles Line 34 with MI EITC and rejects $1 Line 34 drift", async () => {
      const miContract = STATE_AMENDMENT_CONTRACTS.find((c) => c.stateCode === "MI");
      if (!miContract) throw new Error("missing contract for MI");
      const ctx = await buildStateAmendmentContractContext(miContract, "refundable_credit", loadTemplate);
      expect(verifyStateAmendmentContractReadback(miContract, ctx)).toBeGreaterThan(10);
      const rb = ctx.readbackByTemplate.mi_1040;
      if (!rb) throw new Error("missing mi_1040 readback");
      const line25 = Number(rb.text["Line 25"] ?? "0");
      const line28b = Number(rb.text["Line 28b"] ?? "0");
      const line31 = Number(rb.text["Line 31"] ?? "0");
      const line32 = Number(rb.text["Line 32"] ?? "0");
      const line33c = Number(rb.text["Line 33c"] ?? "0");
      const line34 = Number(rb.text["Line 34"] ?? "0");
      const line36 = Number(rb.text["Line 36"] ?? "0");
      const line37 = Number(rb.text["Line 37"] ?? "0");
      expect(line28b).toBeGreaterThan(0);
      expect(line34).toBe(line28b + line31 + line32 + line33c);
      expect(line37 - line36).toBe(line34 - line25);
      const driftedRb = cloneReadback(ctx);
      const driftedEntry = driftedRb.mi_1040;
      if (!driftedEntry) throw new Error("missing drifted mi_1040 readback");
      driftedEntry.text["Line 34"] = String(line34 - 1);
      expect(() => miContract.verifyLineSums({ ...ctx, readbackByTemplate: driftedRb })).toThrow();
    }, 30_000);
  },
);
