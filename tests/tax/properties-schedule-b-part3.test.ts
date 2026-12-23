import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mapScheduleBFields, SCHEDULE_B_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { fillTemplateDocument } from "../../src/export/pdf/pdf-merge.js";
import { ExportReconciliationError, reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const F1040SB_PATH = resolve(process.cwd(), "assets/forms/2025/f1040sb.pdf");
const HAS_OFFICIAL_F1040SB = existsSync(F1040SB_PATH);

const dollars = (n: number): number => n * 100;

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: dollars(80_000), box2FedWithheldCents: dollars(10_000) }],
    form1099Ints: [],
    form1099Divs: [],
    ...overrides,
  };
}

describe("Schedule B Part III foreign disclosures", () => {
  it("maps Part III checkboxes, line 7b countries, filing plan attachment, and reconciliation across randomized foreign scenarios", () => {
    const countryPool = ["AU", "CA", "CH", "DE", "FR", "GB", "IE", "JP", "NL", "SG"];
    runProperty({
      name: "schedule B Part III independent oracle",
      runs: 40,
      baseSeed: 0x5cb3,
      generate: (rng) => {
        const accountCount = rng.int(0, 4);
        const accounts = Array.from({ length: accountCount }, (_, i) => {
          const maxDollars = rng.pick([0, 2_000, 5_000, 10_000, 10_001, 25_000]);
          const hasCountry = rng.bool(0.8);
          return {
            id: `acct-${i + 1}`,
            owner: "primary" as const,
            kind: "financial_account" as const,
            countryCode: hasCountry ? rng.pick(countryPool) : undefined,
            maxValueCents: dollars(maxDollars),
            yearEndValueCents: dollars(Math.floor(maxDollars / 2)),
          };
        });
        const foreignTrust = rng.bool(0.35);
        const interestDollars = rng.pick([0, 500, 1_500, 1_501]);
        return { accounts, foreignTrust, interestDollars };
      },
      check: ({ accounts, foreignTrust, interestDollars }) => {
        const input = baseDraft({
          form1099Ints: interestDollars > 0 ? [{ id: "i1", payer: "US Bank", box1InterestCents: dollars(interestDollars) }] : [],
          foreignAssets: { assets: accounts, foreignTrustGrantorOrDistribution: foreignTrust },
        });
        const result = calculateReturn(input);
        const sb = mapScheduleBFields(input, result);
        const plan = buildFilingPlan(input, result);

        const expectedHasAccount = accounts.length > 0;
        const aggregateMaxCents = accounts.reduce((acc, a) => acc + a.maxValueCents, 0);
        const expectedFbar = expectedHasAccount && aggregateMaxCents > dollars(10_000);
        const expectedCountries = expectedFbar ? [...new Set(accounts.flatMap((a) => (a.countryCode ? [a.countryCode] : [])))].sort() : [];
        const expectedScheduleBTriggered = interestDollars > 1_500 || expectedHasAccount || foreignTrust;

        expect(sb.checkboxes[SCHEDULE_B_FIELDS.part3Line7aYes] === true).toBe(expectedHasAccount);
        expect(sb.checkboxes[SCHEDULE_B_FIELDS.part3Line7aNo] === true).toBe(!expectedHasAccount);
        expect(sb.checkboxes[SCHEDULE_B_FIELDS.part3Line7aFbarYes] === true).toBe(expectedHasAccount && expectedFbar);
        expect(sb.checkboxes[SCHEDULE_B_FIELDS.part3Line7aFbarNo] === true).toBe(expectedHasAccount && !expectedFbar);
        expect(sb.checkboxes[SCHEDULE_B_FIELDS.part3Line8Yes] === true).toBe(foreignTrust);
        expect(sb.checkboxes[SCHEDULE_B_FIELDS.part3Line8No] === true).toBe(!foreignTrust);

        const actualCountries = [sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries1], sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries2]]
          .filter((v): v is string => typeof v === "string" && v.trim() !== "")
          .flatMap((v) => v.split(",").map((c) => c.trim()));
        expect(actualCountries).toEqual(expectedCountries);

        const hasScheduleBAttachment = plan.paperPacket.requiredAttachments.includes("Schedule B (included in Federal packet)");
        expect(hasScheduleBAttachment).toBe(expectedScheduleBTriggered);
        expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
      },
    });
  });

  it("populates Part III and triggers Schedule B for low-interest ($500) + $25,000 Swiss account", () => {
    const input = baseDraft({
      form1099Ints: [{ id: "i1", payer: "Ally Bank", box1InterestCents: dollars(500) }],
      foreignAssets: {
        assets: [
          { id: "swiss-acct", owner: "primary", countryCode: "CH", maxValueCents: dollars(25_000), yearEndValueCents: dollars(25_000) },
        ],
        foreignTrustGrantorOrDistribution: false,
      },
    });
    const result = calculateReturn(input);
    const sb = mapScheduleBFields(input, result);
    expect(sb.checkboxes).toEqual({
      [SCHEDULE_B_FIELDS.part3Line7aYes]: true,
      [SCHEDULE_B_FIELDS.part3Line7aFbarYes]: true,
      [SCHEDULE_B_FIELDS.part3Line8No]: true,
    });
    expect(sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries1]).toBe("CH");
    expect(sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries2]).toBeUndefined();

    const plan = buildFilingPlan(input, result);
    expect(plan.paperPacket.requiredAttachments).toContain("Schedule B (included in Federal packet)");
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
  });

  it("leaves FBAR boxes and line 7b blank when line7aAccount is false and line8ForeignTrust is true", () => {
    const input = baseDraft({ foreignAssets: { assets: [], foreignTrustGrantorOrDistribution: true } });
    const result = calculateReturn(input);
    const sb = mapScheduleBFields(input, result);
    expect(sb.checkboxes).toEqual({ [SCHEDULE_B_FIELDS.part3Line7aNo]: true, [SCHEDULE_B_FIELDS.part3Line8Yes]: true });
    expect(sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries1]).toBeUndefined();
    expect(sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries2]).toBeUndefined();

    const plan = buildFilingPlan(input, result);
    expect(plan.paperPacket.requiredAttachments).toContain("Schedule B (included in Federal packet)");
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
  });

  it("leaves line 7b blank when FBAR is required with missing country codes while keeping FOREIGN_ACCOUNT_COUNTRY_MISSING warning", () => {
    const input = baseDraft({
      foreignAssets: {
        assets: [{ id: "unknown-country", owner: "primary", maxValueCents: dollars(25_000), yearEndValueCents: dollars(20_000) }],
        foreignTrustGrantorOrDistribution: false,
      },
    });
    const result = calculateReturn(input);
    expect(result.warnings.some((w) => w.code === "FOREIGN_ACCOUNT_COUNTRY_MISSING")).toBe(true);
    const sb = mapScheduleBFields(input, result);
    expect(sb.checkboxes).toEqual({
      [SCHEDULE_B_FIELDS.part3Line7aYes]: true,
      [SCHEDULE_B_FIELDS.part3Line7aFbarYes]: true,
      [SCHEDULE_B_FIELDS.part3Line8No]: true,
    });
    expect(sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries1]).toBeUndefined();
    expect(sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries2]).toBeUndefined();
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
  });

  it("keeps checkboxes empty and text keys unchanged for domestic returns without foreignAssets", () => {
    const input = baseDraft({ form1099Ints: [{ id: "i1", payer: "Ally Bank", box1InterestCents: dollars(500) }] });
    const result = calculateReturn(input);
    const sb = mapScheduleBFields(input, result);
    expect(sb.checkboxes).toEqual({});
    expect(sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries1]).toBeUndefined();
    expect(sb.text[SCHEDULE_B_FIELDS.part3Line7bCountries2]).toBeUndefined();

    const plan = buildFilingPlan(input, result);
    expect(plan.paperPacket.requiredAttachments).not.toContain("Schedule B (included in Federal packet)");
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
  });

  it("rejects missing, conflicting, or mutated Part III checkboxes and line 7b countries during strict reconciliation", () => {
    const input = baseDraft({
      form1099Ints: [{ id: "i1", payer: "Ally Bank", box1InterestCents: dollars(500) }],
      foreignAssets: {
        assets: [
          { id: "ch", owner: "primary", countryCode: "CH", maxValueCents: dollars(15_000), yearEndValueCents: dollars(15_000) },
          { id: "jp", owner: "primary", countryCode: "JP", maxValueCents: dollars(5_000), yearEndValueCents: dollars(5_000) },
        ],
        foreignTrustGrantorOrDistribution: false,
      },
    });
    const result = calculateReturn(input);
    const baseSb = mapScheduleBFields(input, result);
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: baseSb })).not.toThrow();

    const expectReconcileFailure = (
      tampered: typeof baseSb,
      expectedField: string,
      expectedCode: "checkbox_mismatch" | "line_mismatch",
    ) => {
      let caught: unknown;
      try {
        reconcileOfficialPdfFields(input, result, { scheduleB: tampered });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ExportReconciliationError);
      const issues = caught instanceof ExportReconciliationError ? caught.issues : [];
      expect(issues.some((i) => i.scope === "f1040sb" && i.field === expectedField && i.code === expectedCode)).toBe(true);
    };

    expectReconcileFailure(
      { ...baseSb, checkboxes: { ...baseSb.checkboxes, [SCHEDULE_B_FIELDS.part3Line7aYes]: false } },
      SCHEDULE_B_FIELDS.part3Line7aYes,
      "checkbox_mismatch",
    );
    expectReconcileFailure(
      { ...baseSb, checkboxes: { ...baseSb.checkboxes, [SCHEDULE_B_FIELDS.part3Line7aNo]: true } },
      SCHEDULE_B_FIELDS.part3Line7aNo,
      "checkbox_mismatch",
    );
    expectReconcileFailure(
      { ...baseSb, checkboxes: { ...baseSb.checkboxes, [SCHEDULE_B_FIELDS.part3Line8Yes]: true } },
      SCHEDULE_B_FIELDS.part3Line8Yes,
      "checkbox_mismatch",
    );
    const withoutCountries = { ...baseSb.text };
    delete withoutCountries[SCHEDULE_B_FIELDS.part3Line7bCountries1];
    expectReconcileFailure({ ...baseSb, text: withoutCountries }, SCHEDULE_B_FIELDS.part3Line7bCountries1, "line_mismatch");
    expectReconcileFailure(
      { ...baseSb, text: { ...baseSb.text, [SCHEDULE_B_FIELDS.part3Line7bCountries1]: "CH" } },
      SCHEDULE_B_FIELDS.part3Line7bCountries1,
      "line_mismatch",
    );
    expectReconcileFailure(
      { ...baseSb, text: { ...baseSb.text, [SCHEDULE_B_FIELDS.part3Line7bCountries2]: "DE" } },
      SCHEDULE_B_FIELDS.part3Line7bCountries2,
      "line_mismatch",
    );

    const trustInput = baseDraft({ foreignAssets: { assets: [], foreignTrustGrantorOrDistribution: true } });
    const trustResult = calculateReturn(trustInput);
    const trustSb = mapScheduleBFields(trustInput, trustResult);
    expect(() =>
      reconcileOfficialPdfFields(trustInput, trustResult, {
        scheduleB: { ...trustSb, checkboxes: { ...trustSb.checkboxes, [SCHEDULE_B_FIELDS.part3Line7aFbarNo]: true } },
      }),
    ).toThrow(ExportReconciliationError);
    expect(() =>
      reconcileOfficialPdfFields(trustInput, trustResult, {
        scheduleB: { ...trustSb, text: { ...trustSb.text, [SCHEDULE_B_FIELDS.part3Line7bCountries1]: "CH" } },
      }),
    ).toThrow(ExportReconciliationError);
  });

  it.skipIf(!HAS_OFFICIAL_F1040SB)(
    "round-trips Part III checkboxes and multi-line country codes on the official 2025 f1040sb.pdf template",
    async () => {
      const template = new Uint8Array(readFileSync(F1040SB_PATH));

      const swissInput = baseDraft({
        form1099Ints: [{ id: "i1", payer: "Ally Bank", box1InterestCents: dollars(500) }],
        foreignAssets: {
          assets: [{ id: "ch", owner: "primary", countryCode: "CH", maxValueCents: dollars(25_000), yearEndValueCents: dollars(25_000) }],
          foreignTrustGrantorOrDistribution: false,
        },
      });
      const swissResult = calculateReturn(swissInput);
      const swissFilled = await fillTemplateDocument(template, "Schedule B", mapScheduleBFields(swissInput, swissResult), false, true);
      expect(swissFilled.diagnostics).toEqual([]);
      expect(swissFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line7aYes]).toBe(true);
      expect(swissFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line7aNo]).toBe(false);
      expect(swissFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line7aFbarYes]).toBe(true);
      expect(swissFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line7aFbarNo]).toBe(false);
      expect(swissFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line8Yes]).toBe(false);
      expect(swissFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line8No]).toBe(true);
      expect(swissFilled.readback.text[SCHEDULE_B_FIELDS.part3Line7bCountries1]).toBe("CH");
      expect(swissFilled.readback.text[SCHEDULE_B_FIELDS.part3Line7bCountries2]).toBeUndefined();
      expect(() => reconcileOfficialPdfFields(swissInput, swissResult, { scheduleB: swissFilled.readback })).not.toThrow();

      const twentyCountries = [
        "AU",
        "BE",
        "CA",
        "CH",
        "DE",
        "DK",
        "ES",
        "FI",
        "FR",
        "GB",
        "IE",
        "IT",
        "JP",
        "KR",
        "LU",
        "NL",
        "NO",
        "NZ",
        "SE",
        "SG",
      ];
      const manyInput = baseDraft({
        foreignAssets: {
          assets: twentyCountries.map((countryCode, i) => ({
            id: `acct-${i + 1}`,
            owner: "primary" as const,
            countryCode,
            maxValueCents: dollars(2_000),
            yearEndValueCents: dollars(1_000),
          })),
          foreignTrustGrantorOrDistribution: true,
        },
      });
      const manyResult = calculateReturn(manyInput);
      const manyFilled = await fillTemplateDocument(template, "Schedule B", mapScheduleBFields(manyInput, manyResult), false, true);
      expect(manyFilled.diagnostics).toEqual([]);
      expect(manyFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line7aYes]).toBe(true);
      expect(manyFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line7aFbarYes]).toBe(true);
      expect(manyFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line8Yes]).toBe(true);
      expect(manyFilled.readback.checkboxes[SCHEDULE_B_FIELDS.part3Line8No]).toBe(false);
      expect(manyFilled.readback.text[SCHEDULE_B_FIELDS.part3Line7bCountries1]).toBe(twentyCountries.slice(0, 12).join(", "));
      expect(manyFilled.readback.text[SCHEDULE_B_FIELDS.part3Line7bCountries2]).toBe(twentyCountries.slice(12).join(", "));
      expect(() => reconcileOfficialPdfFields(manyInput, manyResult, { scheduleB: manyFilled.readback })).not.toThrow();
    },
  );
});
