import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import type { FederalDependent, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";

type Json = Record<string, unknown>;
type EicDetails = NonNullable<FederalDependent["eicDetails"]>;

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function templatePayload(fields: string[]): Json {
  const result = dispatchToolCall("taxharness_template", { fields, detail: "full" });
  expect(result.isError).not.toBe(true);
  const [block] = result.content;
  if (block?.type !== "text") throw new Error("expected a text block");
  return record(JSON.parse(block.text));
}

const TEMPLATE_FIELDS = [
  "federalDependentCredits",
  "w2s",
  "employerDependentCareBenefitsCents",
  "form1098Es",
  "studentLoanInterest",
  "stateEstimatedPaymentsCents",
];

const COMPLETE_CHILD: FederalDependent = {
  tin: "work_ssn",
  qualifyingChildUnder17: true,
  meetsCitizenshipRequirement: true,
  eicDetails: {
    qualifyingForEic: true,
    firstName: "Ava",
    lastName: "Lee",
    ssn: "900-11-2222",
    birthYear: 2021,
    relationship: "daughter",
    monthsInUs: 12,
    youngerChild: true,
  },
};

function returnWithDependents(dependents: FederalDependent[]): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 1_500_000, box2FedWithheldCents: 0 }],
    earnedIncomeCredit: { qualifyingChildrenCount: 1 },
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
  };
}

function scheduleEicBlockerMessage(input: TaxReturnInputDraft): string | undefined {
  const result = calculateReturn(input);
  return filingReadiness(input, result).reasons.find((reason) => reason.code === "SCHEDULE_EIC_CHILD_DETAILS_INCOMPLETE")?.message;
}

describe("Wave 3 schema hints and Schedule EIC blocker detail", () => {
  it("returns concise descriptions for dependent care, 1098-E, EIC, and state estimated payment fields", () => {
    const schemas = record(templatePayload(TEMPLATE_FIELDS).fieldSchemas);
    for (const field of TEMPLATE_FIELDS) {
      expect(typeof record(schemas[field]).description, field).toBe("string");
      expect(String(record(schemas[field]).description).trim().length, field).toBeGreaterThan(0);
    }

    const w2Props = record(record(record(schemas.w2s).items).properties);
    const box10 = String(record(w2Props.box10DependentCareBenefitsCents).description);
    const employer = String(record(schemas.employerDependentCareBenefitsCents).description);
    expect(box10).toContain("box10DependentCareBenefitsCents");
    expect(box10).toContain("employerDependentCareBenefitsCents");
    expect(box10).toContain("not both");
    expect(employer).toContain("box10DependentCareBenefitsCents");
    expect(employer).toContain("not both");

    const studentLoanProps = record(record(schemas.studentLoanInterest).properties);
    const manualInterest = String(record(studentLoanProps.interestPaidCents).description);
    const form1098Es = String(record(schemas.form1098Es).description);
    expect(form1098Es).toContain("form1098Es[]");
    expect(form1098Es).toContain("studentLoanInterest.interestPaidCents");
    expect(form1098Es).toContain("not both");
    expect(manualInterest).toContain("form1098Es[]");
    expect(manualInterest).toContain("not both");

    const dependents = record(record(record(schemas.federalDependentCredits).properties).dependents);
    const eicDetails = record(record(record(dependents.items).properties).eicDetails);
    const youngerChild = String(record(record(eicDetails.properties).youngerChild).description);
    expect(youngerChild).toContain("Schedule EIC");
    expect(youngerChild.toLowerCase()).toContain("younger");
    expect(youngerChild.toLowerCase()).toContain("disabled");

    const statePayments = String(record(schemas.stateEstimatedPaymentsCents).description);
    expect(statePayments).toContain("IL");
    expect(statePayments).toContain("200000");
  });

  it("keeps tools/list within full and compact byte budgets", () => {
    const fullBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(resolveStdioTools(false)) }));
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(DISCOVERY_TOOLS) }));
    expect(fullBytes).toBeLessThanOrEqual(30_000);
    expect(compactBytes).toBeLessThanOrEqual(2_200);
  });

  it("names youngerChild when it is omitted or false on a qualifying child", () => {
    const omitted = returnWithDependents([{ ...COMPLETE_CHILD, eicDetails: { ...COMPLETE_CHILD.eicDetails, youngerChild: undefined } }]);
    const omittedMessage = scheduleEicBlockerMessage(omitted) ?? "";
    expect(omittedMessage).toContain("youngerChild");
    expect(omittedMessage).toContain("federalDependentCredits.dependents[0].eicDetails");

    const falseChild = returnWithDependents([{ ...COMPLETE_CHILD, eicDetails: { ...COMPLETE_CHILD.eicDetails, youngerChild: false } }]);
    const falseMessage = scheduleEicBlockerMessage(falseChild) ?? "";
    expect(falseMessage).toContain("youngerChild");

    expect(scheduleEicBlockerMessage(returnWithDependents([COMPLETE_CHILD]))).toBeUndefined();
  });

  it("names each exact missing qualifying child field", () => {
    fc.assert(
      fc.property(fc.constantFrom("firstName", "lastName", "ssn", "birthYear", "relationship", "monthsInUs", "youngerChild"), (field) => {
        const eicDetails: Record<string, unknown> = { ...COMPLETE_CHILD.eicDetails };
        delete eicDetails[field];
        const input = returnWithDependents([{ ...COMPLETE_CHILD, eicDetails: eicDetails as EicDetails }]);
        expect(scheduleEicBlockerMessage(input) ?? "", field).toContain(field);
      }),
      { numRuns: 50 },
    );
  });
});
