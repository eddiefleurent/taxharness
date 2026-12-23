import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, type PDFForm } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { buildStateAmendmentPackets } from "../../src/export/amendments/state-amendment-packet.js";
import * as plansModule from "../../src/export/amendments/state-amendment-plans.js";
import {
  AZ_140X_FIELDS,
  CO_0104X_FIELDS,
  GA_500X_FIELDS,
  MN_M1X_FIELDS,
} from "../../src/export/amendments/state-amendment-resident-maps.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { generateAmendmentPacket } from "../../src/export/index.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const loadAll = async (key: string): Promise<Uint8Array | undefined> => (existsSync(asset(key)) ? readFileSync(asset(key)) : undefined);

type AmendState = "GA" | "OH" | "MI" | "CO" | "AZ" | "MN";

interface Scenario {
  state: AmendState;
  wagesDollars?: number;
  originalInterestDollars: number;
  correctedInterestDollars: number;
  originalWithheldDollars: number;
  correctedWithheldDollars: number;
  priorPaidDollars: number;
  priorOverpaymentDollars: number;
  partYear?: boolean;
  qualifyingChildren?: number;
  ohioCredit?: boolean;
}

function buildInput(
  state: AmendState,
  interestDollars: number,
  withheldDollars: number,
  opts: { partYear?: boolean; wagesDollars?: number; qualifyingChildren?: number } = {},
) {
  const wagesCents = (opts.wagesDollars ?? 75_000) * 100;
  const childCount = opts.qualifyingChildren ?? 0;
  const dependents = Array.from({ length: childCount }, (_, idx) => ({
    id: `dep-${idx + 1}`,
    firstName: `Child${idx + 1}`,
    lastName: "Taxpayer",
    relationship: "child" as const,
    ageAtYearEnd: 6,
    monthsLivedWithTaxpayer: 12,
    qualifyingChildUnder17: true,
    hasValidSsn: true,
  }));
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,

    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents },
    ...(childCount > 0 ? { earnedIncomeCredit: { qualifyingChildrenCount: childCount } } : {}),
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Example Payroll LLC",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 2_500_000,
        state,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: withheldDollars * 100,
      },
    ],
    form1099Ints: interestDollars > 0 ? [{ id: "i1", payer: "Example Bank", box1InterestCents: interestDollars * 100 }] : [],
    ...(opts.partYear ? { partYearStates: [{ state, residency: "part_year" as const, apportionmentRatio: 0.5, residentDays: 183 }] } : {}),
  });
}

async function statePacketFor(scenario: Scenario, loadTemplate = loadAll) {
  const opts = { partYear: scenario.partYear, wagesDollars: scenario.wagesDollars, qualifyingChildren: scenario.qualifyingChildren };
  const original = buildInput(scenario.state, scenario.originalInterestDollars, scenario.originalWithheldDollars, opts);
  const corrected = buildInput(scenario.state, scenario.correctedInterestDollars, scenario.correctedWithheldDollars, opts);
  const before = calculateReturn(original);
  const after = calculateReturn(corrected);
  const report = calculateAmendment(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: {
        [scenario.state]: { paidCents: scenario.priorPaidDollars * 100, overpaymentCents: scenario.priorOverpaymentDollars * 100 },
      },
      reason: "income",
      confirmed: true,
    },
    calculateReturn,
  );
  const packets = await buildStateAmendmentPackets({ input: corrected, before, after, report, loadTemplate });
  const statePacket = packets.find((item) => item.code === scenario.state);
  const stateReport = report.states.find((item) => item.code === scenario.state);
  return { statePacket, stateReport, original, corrected };
}

async function packetFor(scenario: Scenario, loadTemplate = loadAll) {
  const opts = { partYear: scenario.partYear, wagesDollars: scenario.wagesDollars, qualifyingChildren: scenario.qualifyingChildren };
  const original = buildInput(scenario.state, scenario.originalInterestDollars, scenario.originalWithheldDollars, opts);
  const corrected = buildInput(scenario.state, scenario.correctedInterestDollars, scenario.correctedWithheldDollars, opts);
  if (scenario.ohioCredit) {
    corrected.partYearStates = [
      { state: "OH", residency: "full_year" },
      {
        state: "NY",
        residency: "nonresident",
        stateSourceIncomeCents: 3_000_000,
        doubleTaxedIncomeCents: 3_000_000,
        actualOtherStateTaxPaidCents: 10_000,
      },
    ];
  }
  const packet = await generateAmendmentPacket(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: {
        [scenario.state]: { paidCents: scenario.priorPaidDollars * 100, overpaymentCents: scenario.priorOverpaymentDollars * 100 },
      },
      reason: "income",
      confirmed: true,
    },
    loadTemplate,
  );
  const statePacket = packet.statePackets.find((item) => item.code === scenario.state);
  const stateReport = packet.report.states.find((item) => item.code === scenario.state);
  return { packet, statePacket, stateReport, original, corrected };
}

const readInt = (form: PDFForm, name: string): number => {
  const raw = (form.getTextField(name).getText() ?? "").trim();
  expect(raw, `${name} must be an integer dollar amount`).toMatch(/^-?\d+$/);
  return Number(raw);
};

const readOptInt = (form: PDFForm, name: string): number => {
  const raw = (form.getTextField(name).getText() ?? "").trim();
  if (raw === "") return 0;
  expect(raw, `${name} must be an integer dollar amount`).toMatch(/^-?\d+$/);
  return Number(raw);
};

const officialForm = async (statePacket: { tier: string; pdf: Uint8Array; fallbackReason?: string } | undefined): Promise<PDFForm> => {
  if (statePacket?.tier !== "official") throw Error(statePacket?.fallbackReason ?? "expected an official state amendment form");
  return (await PDFDocument.load(statePacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
};

async function readPdfText(bytes: Uint8Array): Promise<string[]> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(
        content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " "),
      );
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

const scenario = {
  originalInterestDollars: 1000,
  correctedInterestDollars: 9000,
  originalWithheldDollars: 3200,
  correctedWithheldDollars: 3400,
  priorPaidDollars: 400,
  priorOverpaymentDollars: 150,
};
const cases = [
  ["GA", "ga_500x", ""],
  ["MI", "mi_1040", "Amended Return Checkbox"],
  ["OH", "oh_it1040", "CHK_AMD"],
  ["CO", "co_0104x", ""],
  ["AZ", "az_140x", ""],
  ["MN", "mn_m1x", "Other explain on back page"],
] as const;
const installed = existsSync(asset("f1040x")) && cases.every(([, key]) => existsSync(asset(`states/${key}`)));

describe("verifyReconciliation line-sum checks", () => {
  it("fails when an inconsistent settlement total is injected", () => {
    const mismatch = verifyReconciliation(
      {
        templateKey: "oh_it1040",
        label: "OH IT 1040 (Amended)",
        pageIndices: [0, 1],
        values: { text: { L14: "3000", L15: "400", L16: "0", L17: "400" }, checkboxes: {}, warnings: [] },
        reconcileFields: [
          ["L14", "3000"],
          ["L15", "400"],
          ["L16", "0"],
          ["L17", "400"],
        ],
        reconcileLineSums: [
          { label: "L17 = L14 + L15 + L16", left: [{ field: "L17" }], right: [{ field: "L14" }, { field: "L15" }, { field: "L16" }] },
        ],
      },
      { text: { L14: "3000", L15: "400", L16: "0", L17: "400" }, checkboxes: {}, warnings: [] },
    );
    expect(mismatch).toContain('line-sum check "L17 = L14 + L15 + L16" failed');
  });
});

describe.skipIf(!installed && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")("Resident amendments", () => {
  it("OH retains both Schedule of Credits pages when the amended return claims a resident credit", async () => {
    const { statePacket } = await packetFor({ ...scenario, state: "OH", ohioCredit: true });
    if (statePacket?.tier !== "official") throw Error(statePacket?.fallbackReason ?? "OH");
    const pages = await readPdfText(statePacket.pdf);
    expect(pages).toHaveLength(5);
    expect(pages[2]).toMatch(/Sequence No. 7/);
    expect(pages[3]).toMatch(/Sequence No. 8/);
    const form = (await PDFDocument.load(statePacket.pdf)).getForm();
    for (const field of ["L9", "SchedC_L38", "SchedC_L39"]) expect(readInt(form, `oh_it1040.${field}`)).toBe(100);
  }, 60_000);

  for (const [state, key, box] of cases) {
    it(`${state} reads back amended fields`, async () => {
      const { statePacket } = await packetFor({ ...scenario, state });
      if (statePacket?.tier !== "official") throw Error(statePacket?.fallbackReason ?? state);
      const doc = await PDFDocument.load(statePacket.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const form = doc.getForm();
      const fields = { GA: Object.values(GA_500X_FIELDS), AZ: AZ_140X_FIELDS, MN: MN_M1X_FIELDS, CO: CO_0104X_FIELDS, OH: [], MI: [] }[
        state
      ];
      for (const field of fields) expect(form.getField(`${key}.${field}`).getName()).toBe(`${key}.${field}`);
      const n = (field: string) => readInt(form, `${key}.${field}`);
      if (box) expect(form.getCheckBox(`${key}.${box}`).isChecked()).toBe(true);
      if (state === "GA") {
        expect([n("L27"), n("L30"), n("L31")]).toEqual([400, 150, 3650]);
        expect(statePacket.pageCount).toBe(6);
        expect(doc.getPageCount()).toBe(6);
        const pages = await readPdfText(statePacket.pdf);
        expect(pages).toHaveLength(6);
        expect(pages.slice(0, 5).join(" ")).not.toMatch(
          /Vendor Code|SCHEDULE 1 ADJUSTMENTS to INCOME|Credit remaining from previous years|Schedule 3 Part-Year Nonresident|Form IND-CR 201|Form IND-CR Summary Worksheet|Schedule 4 Net Operating Loss/i,
        );
        expect(pages[5]).toMatch(/THREE-COLUMN LINE COMPARISON/);
      }
      if (state === "OH") {
        expect([n("L14"), n("L15"), n("L17"), n("L18"), n("L19")]).toEqual([3400, 400, 3800, 150, 3650]);
        expect(statePacket.pageCount).toBe(3);
        expect(doc.getPageCount()).toBe(3);
        const pages = await readPdfText(statePacket.pdf);
        expect(pages).toHaveLength(3);
        expect(pages.slice(0, 2).join(" ")).not.toMatch(
          /Sequence No\. 3|Sequence No\. 5|2025 Schedule of Credits – page 1 of 2|Part A - Total Withholding|Federal Privacy Act Notice/i,
        );
        expect(pages[2]).toMatch(/THREE-COLUMN LINE COMPARISON/);
      }
      if (state === "MI") expect([n("Line 33c"), n("Line 34")]).toEqual([250, 3650]);
      if (state === "CO") {
        expect(form.getRadioGroup(`${key}.RadioButton5`).getSelected()).toBe("RadioButton5");
        expect(n("Form Question 34")).toBe(84000);
        expect(n("Form Question 48")).toBe(n("Form Question 46") + n("Form Question 47"));
        expect(n("Form Question 53")).toBe(n("Form Question 51") + n("Form Question 52"));
      }
      if (state === "MN") {
        expect(form.getCheckBox(`${key}.Single`).isChecked()).toBe(true);
        expect(form.getCheckBox(`${key}.Single_2`).isChecked()).toBe(true);
        expect([n("1"), n("undefined_2"), n("undefined_3"), n("26")]).toEqual([76000, 8000, 84000, 3650]);
        expect(n("31")).toBe(n("29"));
        expect(n("33")).toBe(n("29"));
      }
      if (state === "AZ") expect([n("55ab"), n("55ac"), n("55ad"), n("49")]).toEqual([76000, 8000, 84000, 3650]);
    }, 30000);
    it(`${state} part-year uses a worksheet`, async () => {
      const { statePacket } = await packetFor({ ...scenario, state, partYear: true });
      expect(statePacket?.tier).toBe("worksheet");
    });
    it(`${state} rejects changed templates`, async () => {
      const { statePacket } = await packetFor({ ...scenario, state }, async (k) =>
        k === `states/${key}` ? new Uint8Array([1]) : loadAll(k),
      );
      expect(statePacket?.tier).toBe("worksheet");
    });
  }

  it("OH emits valid L14..L19 sums for positive and negative net payments", async () => {
    const pos = await packetFor({
      state: "OH",
      wagesDollars: 80_000,
      originalInterestDollars: 1000,
      correctedInterestDollars: 9000,
      originalWithheldDollars: 3000,
      correctedWithheldDollars: 3000,
      priorPaidDollars: 400,
      priorOverpaymentDollars: 150,
    });
    const posForm = await officialForm(pos.statePacket);
    expect([
      readInt(posForm, "oh_it1040.L14"),
      readInt(posForm, "oh_it1040.L15"),
      readInt(posForm, "oh_it1040.L17"),
      readInt(posForm, "oh_it1040.L18"),
      readInt(posForm, "oh_it1040.L19"),
    ]).toEqual([3000, 400, 3400, 150, 3250]);

    const neg = await packetFor({
      state: "OH",
      wagesDollars: 80_000,
      originalInterestDollars: 1000,
      correctedInterestDollars: 9000,
      originalWithheldDollars: 1000,
      correctedWithheldDollars: 1000,
      priorPaidDollars: 0,
      priorOverpaymentDollars: 2500,
    });
    const negForm = await officialForm(neg.statePacket);
    expect([readInt(negForm, "oh_it1040.L17"), readInt(negForm, "oh_it1040.L18"), readInt(negForm, "oh_it1040.L19")]).toEqual([
      1000, 2500, 1500,
    ]);
    expect((negForm.getTextField("oh_it1040.L19_NEG").getText() ?? "").trim()).toBe("-");
  }, 30000);

  it("MI includes full EITC on Line 34 and satisfies Line 37 = Line 34 - Line 25", async () => {
    const { statePacket } = await statePacketFor({
      state: "MI",
      wagesDollars: 28_000,
      originalInterestDollars: 0,
      correctedInterestDollars: 1000,
      originalWithheldDollars: 1200,
      correctedWithheldDollars: 1200,
      priorPaidDollars: 100,
      priorOverpaymentDollars: 50,
      qualifyingChildren: 1,
    });
    const form = await officialForm(statePacket);
    expect(readInt(form, "mi_1040.Line 25")).toBe(740);
    expect(readInt(form, "mi_1040.Line 28b")).toBe(1026);
    expect(readInt(form, "mi_1040.Line 31")).toBe(1200);
    expect(readInt(form, "mi_1040.Line 33c")).toBe(50);
    expect(readInt(form, "mi_1040.Line 34")).toBe(2276);
    expect(readInt(form, "mi_1040.Line 37")).toBe(1536);
  }, 30000);

  it("CO populates Lines 31, 38, 44, 45, 51, 52 across balance-due, refund, and refundable-credit cases", async () => {
    const scenarios: Scenario[] = [
      {
        state: "CO",
        wagesDollars: 120_000,
        originalInterestDollars: 0,
        correctedInterestDollars: 15_000,
        originalWithheldDollars: 1000,
        correctedWithheldDollars: 1000,
        priorPaidDollars: 100,
        priorOverpaymentDollars: 0,
      },
      {
        state: "CO",
        wagesDollars: 80_000,
        originalInterestDollars: 1000,
        correctedInterestDollars: 9000,
        originalWithheldDollars: 3000,
        correctedWithheldDollars: 3000,
        priorPaidDollars: 400,
        priorOverpaymentDollars: 150,
      },
      {
        state: "CO",
        wagesDollars: 28_000,
        originalInterestDollars: 0,
        correctedInterestDollars: 1000,
        originalWithheldDollars: 1200,
        correctedWithheldDollars: 1200,
        priorPaidDollars: 100,
        priorOverpaymentDollars: 0,
        qualifyingChildren: 1,
      },
    ];
    for (const sc of scenarios) {
      const { stateReport, statePacket } = await statePacketFor(sc);
      const form = await officialForm(statePacket);
      const q = (num: number) => readOptInt(form, `co_0104x.Form Question ${num}`);
      const settlement = stateReport?.settlement;
      if (!settlement) throw Error("missing CO settlement");
      const engineNetDollars = Math.round((settlement.additionalRefundCents - settlement.additionalOwedCents) / 100);
      expect(q(33)).toBe(q(24) + q(25) + q(26) + q(27) + q(44) + q(29) + q(30) + q(31) + q(32));
      expect(q(39)).toBe(q(33) + q(38));
      expect(q(48)).toBe(q(46) + q(47));
      expect(q(53)).toBe(q(51) + q(52));
      expect(q(55) - q(59)).toBe(engineNetDollars);
      expect(Math.min(q(55), q(59))).toBe(0);
      if (sc.qualifyingChildren) {
        expect(q(31)).toBeGreaterThan(0);
      }
    }
  }, 30000);

  it("MN checks filing status boxes, fills AMOUNT DUE, and reports refundable credits on Line 18", async () => {
    const balanceDue = await statePacketFor({
      state: "MN",
      wagesDollars: 90_000,
      originalInterestDollars: 0,
      correctedInterestDollars: 15_000,
      originalWithheldDollars: 2000,
      correctedWithheldDollars: 2000,
      priorPaidDollars: 0,
      priorOverpaymentDollars: 0,
    });
    const dueForm = await officialForm(balanceDue.statePacket);
    expect(dueForm.getCheckBox("mn_m1x.Single").isChecked()).toBe(true);
    expect(dueForm.getCheckBox("mn_m1x.Single_2").isChecked()).toBe(true);
    const l29 = readInt(dueForm, "mn_m1x.29");
    expect(l29).toBeGreaterThan(0);
    expect(readInt(dueForm, "mn_m1x.31")).toBe(l29);
    expect(readInt(dueForm, "mn_m1x.33")).toBe(l29);

    const refundable = await statePacketFor({
      state: "MN",
      wagesDollars: 28_000,
      originalInterestDollars: 0,
      correctedInterestDollars: 1000,
      originalWithheldDollars: 1200,
      correctedWithheldDollars: 1200,
      priorPaidDollars: 100,
      priorOverpaymentDollars: 0,
      qualifyingChildren: 1,
    });
    const refForm = await officialForm(refundable.statePacket);
    expect(refForm.getCheckBox("mn_m1x.Single").isChecked()).toBe(true);
    expect(refForm.getCheckBox("mn_m1x.Single_2").isChecked()).toBe(true);
    const line18C = readInt(refForm, "mn_m1x.2_11");
    expect(line18C).toBeGreaterThan(0);
    const sum15To22And23 =
      readOptInt(refForm, "mn_m1x.undefined_13") +
      readOptInt(refForm, "mn_m1x.undefined_14") +
      readOptInt(refForm, "mn_m1x.1_11") +
      line18C +
      readOptInt(refForm, "mn_m1x.1_13") +
      readOptInt(refForm, "mn_m1x.2_13") +
      readOptInt(refForm, "mn_m1x.1_15") +
      readOptInt(refForm, "mn_m1x.2_15") +
      readOptInt(refForm, "mn_m1x.23");
    expect(readInt(refForm, "mn_m1x.24")).toBe(sum15To22And23);
  }, 30000);

  it("falls back to structured worksheet when an official form violates a line-sum check", async () => {
    const origPlan = plansModule.planStateAmendmentEntries;
    const spy = vi.spyOn(plansModule, "planStateAmendmentEntries").mockImplementation((args) => {
      const entries = origPlan(args);
      if (entries?.[0]) {
        entries[0].values.text.L17 = "400";
        entries[0].reconcileFields = entries[0].reconcileFields.map(([k, v]) => (k === "L17" ? [k, "400"] : [k, v]));
      }
      return entries;
    });
    try {
      const { statePacket: oh } = await statePacketFor({
        state: "OH",
        wagesDollars: 80_000,
        originalInterestDollars: 1000,
        correctedInterestDollars: 9000,
        originalWithheldDollars: 3000,
        correctedWithheldDollars: 3000,
        priorPaidDollars: 400,
        priorOverpaymentDollars: 150,
      });
      expect(oh?.tier).toBe("worksheet");
      expect(oh?.fallback).toBe(true);
      expect(oh?.fallbackReason).toContain("line-sum check");
    } finally {
      spy.mockRestore();
    }
  }, 30000);

  it("OH, MI, CO and MN final refund and amount-due lines equal the engine settlement", async () => {
    const finalLines = {
      OH: ["oh_it1040.L26", "oh_it1040.L22"],
      MI: ["mi_1040.Line 39", "mi_1040.Line 36"],
      CO: ["co_0104x.Form Question 55", "co_0104x.Form Question 59"],
      MN: ["mn_m1x.27", "mn_m1x.33"],
    } as const;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("OH", "MI", "CO", "MN"),
        fc.integer({ min: 25, max: 120 }),
        fc.integer({ min: 1, max: 15 }),
        fc.integer({ min: 0, max: 2 }),
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 0, max: 3 }),
        async (state, wagesK, interestK, kids, paidH, priorH) => {
          const { statePacket, stateReport } = await statePacketFor({
            state,
            wagesDollars: wagesK * 1000,
            originalInterestDollars: 0,
            correctedInterestDollars: interestK * 1000,
            originalWithheldDollars: wagesK * 40,
            correctedWithheldDollars: wagesK * 40,
            priorPaidDollars: paidH * 100,
            priorOverpaymentDollars: priorH * 100,
            qualifyingChildren: kids,
          });
          if (statePacket?.tier !== "official") throw Error(statePacket?.fallbackReason ?? state);
          const form = (await PDFDocument.load(statePacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
          const [refundField, dueField] = finalLines[state];
          expect(readOptInt(form, refundField) * 100).toBe(stateReport?.settlement?.additionalRefundCents);
          expect(readOptInt(form, dueField) * 100).toBe(stateReport?.settlement?.additionalOwedCents);
        },
      ),
      { numRuns: 16, seed: 643 },
    );
  }, 120000);

  it("preserves signed Minnesota changes", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 990 }), async (correctedInterestDollars) => {
        const { statePacket } = await packetFor({ ...scenario, state: "MN", correctedInterestDollars });
        if (!statePacket) throw Error("missing packet");
        const form = (await PDFDocument.load(statePacket.pdf)).getForm();
        expect(readInt(form, "mn_m1x.undefined_2")).toBe(correctedInterestDollars - 1000);
      }),
      { numRuns: 3 },
    );
  }, 30000);
});
