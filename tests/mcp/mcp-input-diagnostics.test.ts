import { describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";

type Payload = ReturnType<typeof JSON.parse>;

function call(name: string, args: Record<string, unknown>): { isError: boolean; payload: Payload } {
  const result = dispatchToolCall(name, args);
  return { isError: result.isError === true, payload: JSON.parse(result.content[0]?.text ?? "{}") as Payload };
}

function template(args: Record<string, unknown> = {}): Payload {
  return call("taxharness_template", args).payload;
}

function withWage(box1WagesCents: number): Payload {
  return {
    ...template({ includeExamples: false }),
    w2s: [{ id: "w2-1", owner: "primary", employer: "Example Employer", box1WagesCents, box2FedWithheldCents: 0 }],
  };
}

describe("taxharness_template defaults", () => {
  it("starts filing-ready and validates as ready", () => {
    const starter = template();
    expect(starter.roundingMode).toBe("wholeDollar");
    expect(starter.federalDependentCredits).toEqual({ dependents: [] });
    expect(starter.$schema).toBe("taxharness://schema/tax-return-input");
    for (const key of ["w2s", "form1099Ints", "form1099Divs", "form1099Necs", "capitalLots"]) expect(starter[key]).toHaveLength(1);
    const validated = call("taxharness_validate", { input: starter }).payload;
    expect(validated.ok).toBe(true);
    expect(validated.filingReadiness).toBe("ready");
    expect(validated.blockingReasons).toEqual([]);
  });

  it("honours filingStatus, state, and includeExamples", () => {
    const bare = template({ taxYear: 2024, filingStatus: "mfj", state: "NC", includeExamples: false });
    expect(bare).toMatchObject({ taxYear: 2024, filingStatus: "mfj", state: "NC" });
    expect(bare.w2s).toBeUndefined();
    expect(call("taxharness_validate", { input: bare }).payload.ok).toBe(true);
  });

  it("names the field and allowed values when an option is unsupported", () => {
    const badState = call("taxharness_template", { state: "ZZ" });
    expect(badState.isError).toBe(true);
    expect(badState.payload.error).toContain("state");
    expect(badState.payload.error).toContain("NC");
    const badYear = call("taxharness_template", { taxYear: 2019 });
    expect(badYear.payload.error).toContain("2022, 2023, 2024, 2025, 2026");
  });
});

describe("taxharness_validate strictness", () => {
  it("fails on unknown top-level and nested keys instead of dropping them", () => {
    const input = {
      ...template({ includeExamples: false }),
      "1099Ints": [],
      box1Wages: 5,
      w2s: [{ id: "a", owner: "primary", employer: "E", box1WagesCents: 1_000_000, box2FedWithheldCents: 0, bonusCents: 1 }],
    };
    const { isError, payload } = call("taxharness_validate", { input });
    expect(isError).toBe(false);
    expect(payload.ok).toBe(false);
    const keys = payload.unknownKeys.map((entry: Payload) => `${entry.path}|${entry.key}`);
    expect(keys).toEqual(expect.arrayContaining(["|1099Ints", "|box1Wages", "w2s.0|bonusCents"]));
    expect(JSON.stringify(payload.issues)).toContain('Unknown field \\"1099Ints\\"');
    expect(JSON.stringify(payload.issues)).toContain("form1099Ints");
  });

  it("treats identity-looking keys like any other unknown key without privacy lectures", () => {
    const input = { ...template({ includeExamples: false }), ssn: "123-45-6789", taxpayerName: "Jane Q Public" };
    const { payload } = call("taxharness_validate", { input });
    expect(payload.ok).toBe(false);
    expect(payload.unknownKeys.map((entry: Payload) => entry.key)).toEqual(expect.arrayContaining(["ssn", "taxpayerName"]));
    const text = JSON.stringify(payload);
    expect(text).not.toContain("personal information");
    expect(text).not.toContain("[redacted]");
    for (const secret of ["123-45-6789", "Jane Q Public"]) expect(text).not.toContain(secret);
  });

  it("does not echo non-identifier keys", () => {
    const { payload } = call("taxharness_validate", { input: { ...template({ includeExamples: false }), "Jane Q Public 123-45-6789": 1 } });
    expect(payload.ok).toBe(false);
    expect(JSON.stringify(payload)).not.toContain("Jane");
    expect(JSON.stringify(payload)).not.toContain("123-45-6789");
  });

  it("hints when a W-2 amount looks like whole dollars without blocking", () => {
    const small = call("taxharness_validate", { input: withWage(85_000) }).payload;
    expect(small.ok).toBe(true);
    expect(small.hints).toEqual([
      "W-2 #1 box1WagesCents is $850.00 — confirm amounts are in integer cents, not whole dollars",
      "Summary: 1 amount(s) look like whole dollars rather than integer cents — convert dollars to cents (e.g. $85,000 = 8500000) and confirm every flagged field.",
    ]);
    expect(call("taxharness_validate", { input: withWage(8_500_000) }).payload.hints).toEqual([]);
    expect(call("taxharness_validate", { input: withWage(0) }).payload.hints).toEqual([]);
    const underTenThousand = call("taxharness_validate", { input: withWage(500_000) }).payload;
    expect(underTenThousand.ok).toBe(true);
    expect(underTenThousand.hints.length).toBe(2);
  });

  it("surfaces CENTS_ESTIMATE and the dependent roster as blocking reasons with field paths", () => {
    const { payload } = call("taxharness_validate", { input: { taxYear: 2025, filingStatus: "single", state: "none", w2s: [] } });
    expect(payload.ok).toBe(true);
    expect(payload.filingReadiness).toBe("draft");
    const byCode = Object.fromEntries(payload.blockingReasons.map((reason: Payload) => [reason.code, reason]));
    expect(byCode.CENTS_ESTIMATE.fieldPath).toBe("roundingMode");
    expect(byCode.DEPENDENT_CREDIT_DEPENDENT_ROSTER.fieldPath).toBe("federalDependentCredits");
    expect(byCode.CENTS_ESTIMATE.message.length).toBeGreaterThan(10);
  });

  it("lists supported tax years when taxYear is invalid", () => {
    const { payload } = call("taxharness_validate", { input: { taxYear: 1999 } });
    expect(payload.issues[0].message).toContain("2022–2026");
  });

  it("reports readiness on calculate too", () => {
    const ready = call("taxharness_calculate", { input: template() }).payload;
    expect(ready.filingReadiness).toBe("ready");
    expect(ready.manualSteps).toEqual([]);
    const draft = call("taxharness_calculate", { input: { taxYear: 2025, filingStatus: "single", state: "none" } }).payload;
    expect(draft.filingReadiness).toBe("draft");
    expect(draft.blockingReasons.map((reason: Payload) => reason.code)).toEqual(
      expect.arrayContaining(["CENTS_ESTIMATE", "DEPENDENT_CREDIT_DEPENDENT_ROSTER"]),
    );
    expect(Array.isArray(draft.manualSteps)).toBe(true);
  });

  it("includes non-calculated states and all 13 federal credit/penalty fields in taxharness_calculate", () => {
    const txInput = {
      ...template({ taxYear: 2025, filingStatus: "single", state: "TX", includeExamples: false }),
      w2s: [{ id: "w2-1", owner: "primary", employer: "Lone Star Corp", box1WagesCents: 6_500_000, box2FedWithheldCents: 800_000 }],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, age: 8, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    };
    const txCalc = call("taxharness_calculate", { input: txInput }).payload;
    expect(txCalc.states).toHaveLength(1);
    expect(txCalc.states[0]).toMatchObject({ code: "TX", status: "no_income_tax", totalTaxCents: 0 });
    const creditAndPenaltyFields = [
      "priorYearAmtCreditUsedCents",
      "earlyDistributionPenaltyCents",
      "foreignTaxCreditCents",
      "childAndDependentCareCreditCents",
      "educationNonrefundableCreditCents",
      "educationRefundableCreditCents",
      "netPremiumTaxCreditCents",
      "excessAptcRepaymentCents",
      "earnedIncomeCreditCents",
      "excessSocialSecurityCreditCents",
      "childTaxCreditAndOdcCents",
      "additionalChildTaxCreditCents",
      "scheduleRCreditCents",
    ];
    for (const field of creditAndPenaltyFields) {
      expect(Number.isInteger(txCalc.federal[field]), field).toBe(true);
    }
    expect(txCalc.federal.childTaxCreditAndOdcCents).toBeGreaterThan(0);
    expect(txCalc.federal.scheduleRCreditCents).toBe(0);

    const federalOnly = call("taxharness_calculate", { input: { ...txInput, state: "none" } }).payload;
    expect(federalOnly.states).toEqual([]);
  });

  it("surfaces sanitized manualSteps in taxharness_validate and taxharness_calculate", () => {
    const tippedInput = {
      ...template({ taxYear: 2025, filingStatus: "single", state: "NC", includeExamples: false }),
      w2s: [{ id: "w2-1", owner: "primary", employer: "Secret Bistro LLC", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      obbbDeductions: { qualifiedTipsCents: 500_000, qualifiedAutoLoanInterestCents: 100_000 },
    };
    const validated = call("taxharness_validate", { input: tippedInput }).payload;
    const calculated = call("taxharness_calculate", { input: tippedInput }).payload;
    const stepCodes = (payload: Payload) => payload.manualSteps.map((step: Payload) => step.code);
    expect(stepCodes(validated)).not.toContain("SCHEDULE_1A_LINE_13B");
    expect(stepCodes(validated)).toContain("SCHEDULE_1A_VEHICLE_VIN");
    expect(stepCodes(calculated)).toEqual(stepCodes(validated));
    expect(JSON.stringify(validated.manualSteps)).not.toContain("Secret Bistro LLC");
    expect(JSON.stringify(calculated.manualSteps)).not.toContain("Secret Bistro LLC");
  });
});

describe("taxharness_cross_check line keys", () => {
  const input = withWage(8_500_000);
  const AGI = call("taxharness_calculate", { input }).payload.federal.agiCents as number;

  it("accepts Form 1040 line numbers and camelCase keys", () => {
    const byLine = call("taxharness_cross_check", { input, filedLines: { "1z": 8_500_000, "11": AGI } });
    const byKey = call("taxharness_cross_check", { input, filedLines: { line1zWagesCents: 8_500_000, line11AgiCents: AGI } });
    expect(byLine.isError).toBe(false);
    expect(byLine.payload.matched).toBe(true);
    expect(byKey.payload.rows).toEqual(byLine.payload.rows);
  });

  it("names an unknown key and lists accepted keys", () => {
    const { isError, payload } = call("taxharness_cross_check", { input, filedLines: { "99x": 1 } });
    expect(isError).toBe(true);
    expect(payload.error).toContain('"99x"');
    expect(payload.error).toContain("25d (line25dWithholdingCents)");
    expect(payload.acceptedKeys).toHaveLength(40);
    expect(payload.acceptedKeys).toContainEqual(expect.objectContaining({ line: "3a", label: "Qualified dividends" }));
    expect(payload.acceptedKeys).toContainEqual(expect.objectContaining({ line: "35a", key: "line35aRefundedCents" }));
  });

  it("explains the expected text format when filedText parses no lines", () => {
    const { isError, payload } = call("taxharness_cross_check", { input, filedText: "hello world" });
    expect(isError).toBe(true);
    expect(payload.hint).toContain("pdftotext");
    expect(payload.hint).toContain("filedLines");
  });
});
