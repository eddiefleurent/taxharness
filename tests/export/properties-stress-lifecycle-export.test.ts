import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mapCaSchXFields } from "../../src/export/amendments/state-amendment-ca-il-maps.js";
import { mapNj1040XFields } from "../../src/export/amendments/state-amendment-nj-map.js";
import { mapNyIt201XFields } from "../../src/export/amendments/state-amendment-ny-nj-maps.js";
import { SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import {
  FORM_1040_FIELDS,
  fillOfficialIrsForms,
  formatIrsDollarString,
  generateAmendmentPacket,
  mapForm1040Fields,
  mapForm1040XFields,
  mapSchedule1Fields,
  mapScheduleDFields,
  reconcileForm1040XFields,
  SCHEDULE_D_FIELDS,
} from "../../src/export/index.js";
import { reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";
import { skipsWithoutOfficialForms } from "../helpers/official-forms.js";

const wage = (n: number, state = "CA") => ({
  id: "w",
  owner: "primary",
  employer: "Factory",
  state,
  box3SsWagesCents: n,
  box1WagesCents: n,
  box16StateWagesCents: n,
  box2FedWithheldCents: 1800000,
  box17StateWithheldCents: 700000,
});
const lot = (id: string, term: string, p: number, b: number) => ({
  id,
  term,
  source: "1099-b",
  covered: true,
  broker: "Broker",
  accountId: "acct",
  description: id,
  symbol: id,
  quantity: 10,
  dateAcquired: term === "short" ? "2024-07-01" : "2021-02-01",
  dateSold: "2024-11-01",
  proceedsCents: p,
  costBasisCents: b,
});
const prior = AuditInputSchema.parse({
  taxYear: 2024,
  state: "CA",
  filingStatus: "single",
  roundingMode: "cents",
  w2s: [wage(10000000)],
  priorYearAmtCreditCents: 2000000,
  scheduleA: { charitableCashCents: 7000000 },
  passiveActivities: [{ id: "p", name: "Venture", currentIncomeOrLossCents: -345678 }],
  capitalLots: [lot("ST", "short", 100000, 800000), lot("LT", "long", 100000, 600000), lot("XYZ", "short", 100000, 123456)],
  capitalAcquisitions: [
    {
      id: "buy",
      broker: "Other",
      accountId: "other",
      description: "XYZ",
      symbol: "XYZ",
      quantity: 10,
      dateAcquired: "2024-11-10",
      costBasisCents: 130000,
    },
  ],
});
const source = calculateReturn(prior);
const seed = rollForward(source, prior);
const current = (n: number, state = "CA", late = true, roundingMode = "cents") =>
  AuditInputSchema.parse({
    ...seed,
    carryoverLedger: { ...seed.carryoverLedger, reviewed: true },
    federalDependentCredits: { dependents: [] },
    state,
    roundingMode,
    w2s: [wage(n, state)],
    scheduleA: { mortgageInterestCents: 2100017, charitableCashCents: 12023 },
    scheduleCBusinesses: [{ id: "c", businessName: "Studio", grossReceiptsCents: 523456, advertisingCents: 12345 }],
    scheduleEProperties: [{ address: "Synthetic", rentsReceivedCents: 456789, repairsCents: 23456 }],
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 23456 }],
    form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 32109, box1bQualifiedDividendsCents: 12345 }],
    capitalLots: [
      { ...lot("XYZ", "short", 345678, 130000), broker: "Other", accountId: "other", dateAcquired: "2024-11-10", dateSold: "2025-04-01" },
      ...(late
        ? [
            { ...lot("Late", "long", 1800043, 210015), dateSold: "2025-09-10" },
            { ...lot("Loss", "short", 100019, 135067), dateAcquired: "2025-03-02", dateSold: "2025-07-01", washSaleDisallowedCents: 11327 },
          ]
        : []),
    ],
  });

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const pdfTest = (keys: string[]) => it.skipIf(skipsWithoutOfficialForms(keys.filter((k) => !existsSync(asset(k)))));
const load = (key: string) => readFileSync(asset(key));
it("conserves all opening balances across calculation, sale and a second rollover", () => {
  const input = current(12000000, "CA", false);
  const next = calculateReturn(input);
  expect(input.taxYear).toBe(2025);
  expect(next.invariants).toEqual([]);
  const f = next.federal;
  const old = source.federal;
  const entries = seed.carryoverLedger.entries;
  for (const [kind, amountCents] of Object.entries({
    shortTerm: old.scheduleD.shortTermCapitalLossCarryforwardCents,
    longTerm: old.scheduleD.longTermCapitalLossCarryforwardCents,
    amt: old.form8801?.nextYearCreditAvailableCents,
    passive: 345678,
    charityCash: old.scheduleA?.charitableCashCarryoverOutCents,
    wash: 23456,
  })) {
    expect(amountCents).toBeGreaterThan(0);
    expect(entries.filter((e) => e.kind === kind)).toMatchObject([{ amountCents }]);
  }
  expect(f.scheduleD.netShortTermGainLossCents + old.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(345678 - 153456);
  expect(f.scheduleD.netLongTermGainLossCents).toBe(-old.scheduleD.longTermCapitalLossCarryforwardCents);
  expect(f.scheduleD.washSaleRollover).toMatchObject({ appliedBasisAdjustmentCents: 23456, remaining: [], held: [] });
  expect(f.form8801?.priorCreditAvailableCents).toBe(old.form8801?.nextYearCreditAvailableCents);
  expect(f.form8582?.activities.filter((a) => a.id === "p")).toMatchObject([{ priorSuspendedLossCents: 345678, allowedLossCents: 345678 }]);
  expect(f.scheduleA?.charitableCashDeductibleCents).toBe(12023);
  const after = rollForward(next, input).carryoverLedger.entries;
  expect(after.filter((e) => ["wash", "passive", "charityCash"].includes(e.kind))).toMatchObject([
    { kind: "charityCash", originYear: 2024, amountCents: old.scheduleA?.charitableCashCarryoverOutCents },
  ]);
});

function amendment(state: string, direction: number, mode = "cents") {
  const original = current(12000000, state, false, mode);
  const corrected = current(12000000 + direction * 3000000, state, true, mode);
  const before = calculateReturn(original),
    after = calculateReturn(corrected);
  const details = {
    original,
    previouslyAdjusted: false,
    paidCents: 0,
    overpaymentCents: before.federal.totalPaymentsCents - before.federal.totalTaxCents,
    statePayments: { [state]: { paidCents: before.state.amountOwedCents, overpaymentCents: before.state.refundCents } },
    reason: "income" as const,
    confirmed: true as const,
  };
  return { before, after, corrected, details, report: calculateAmendment(corrected, details, calculateReturn) };
}
const states = ["CA", "NY", "NJ"] as const;
describe.each(states)("%s amendments", (state) => {
  it.each([-1, 1])("reconciles both filed columns and settlement for correction direction %i", (direction) => {
    const { report, before, after } = amendment(state, direction);
    const st = report.states[0]!;
    expect(st).toMatchObject({ code: state, changed: true });
    for (const row of [...report.rows, ...st.rows]) expect(row.changeCents).toBe(row.correctedCents - row.originalCents);
    for (const [side, result] of [
      ["originalCents", before],
      ["correctedCents", after],
    ] as const) {
      const f = result.federal;
      expect(Object.fromEntries(report.rows.map((row) => [row.line, row[side]]))).toMatchObject({
        "1": f.agiCents,
        "2": f.deductionCents,
        "4a": f.qbiDeductionCents,
        "5": f.taxableIncomeCents,
        "11": f.totalTaxCents,
        "12": f.totalWithheldCents,
      });
      expect(
        st.rows
          .map((row) => [row.line, row.label, row[side]])
          .filter((row) => row[2])
          .sort(),
      ).toEqual(
        result.state.lines
          .filter((l) => l.amountCents)
          .map((l) => [l.line, l.label, l.amountCents])
          .sort(),
      );
    }
    const fed = after.federal.totalTaxCents - before.federal.totalTaxCents;
    const local = before.state.refundCents - before.state.amountOwedCents - after.state.refundCents + after.state.amountOwedCents;
    expect(Math.sign(fed)).toBe(direction);
    expect(Math.sign(local)).toBe(direction);
    expect(report.settlement).toMatchObject({ "20": Math.max(fed, 0), "21": Math.max(-fed, 0), "22": Math.max(-fed, 0) });
    expect(st.settlement).toMatchObject({ additionalOwedCents: Math.max(local, 0), additionalRefundCents: Math.max(-local, 0) });
    reconcileForm1040XFields(report, mapForm1040XFields(report));
  });
});
it("reconciles the amended TXF down to each detail lot and signed summary amount", () => {
  const input = current(15000000),
    result = calculateReturn(input);
  const wire = exportTxf(input, result);
  reconcileTxfExport(input, result, wire);
  const parsed = parseTxf(wire, { exportVerification: true });
  expect(parsed.warnings).toEqual([]);
  expect(parsed.form1099Ints).toMatchObject([{ payer: "Bank", box1InterestCents: 23456 }]);
  expect(parsed.form1099Divs).toMatchObject([{ payer: "Fund", box1aOrdinaryDividendsCents: 32109, box1bQualifiedDividendsCents: 12345 }]);
  expect(parsed.capitalLots.map((l) => [l.description, l.proceedsCents, l.costBasisCents, l.washSaleDisallowedCents]).sort()).toEqual([
    ["Late", 1800043, 210015, 0],
    ["Loss", 100019, 135067, 11327],
    ["XYZ", 345678, 153456, 0],
  ]);
  const summary = wire
    .split("\r\n^\r\n")
    .filter((r) => /P(Factory|Schedule [ACE])/.test(r))
    .map((r) => [r.match(/^N(\d+)/m)?.[1], r.match(/^\$([^\r\n]+)/m)?.[1]]);
  expect(summary.sort()).toEqual(
    Object.entries({
      460: "150000.00",
      461: "-18000.00",
      464: "-7000.00",
      283: "-21000.17",
      280: "-120.23",
      293: "5234.56",
      302: "-123.45",
      326: "4567.89",
      336: "-234.56",
    }).sort(),
  );
});

const keys = [
  "f1040",
  "f1040s1",
  "f1040s2",
  "f1040s3",
  "f1040sa",
  "f1040sb",
  "f1040sc",
  "f1040sd",
  "f1040se",
  "f1040sse",
  "f8995",
  "f8801",
  "f8582",
  "f8949",
];
const stateKeys = { CA: ["ca_schx", "ca_540"], NY: ["ny_it201x"], NJ: ["nj_1040x"] };
async function readback(bytes: Uint8Array) {
  const form = (await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest })).getForm();
  return (prefix: string, fields: { text: Record<string, string>; checkboxes?: Record<string, boolean | string> }) => {
    expect(Object.keys(fields.text).length).toBeGreaterThan(0);
    for (const [name, value] of Object.entries(fields.text)) {
      const key = `${prefix}.${name}`;
      expect(form.getTextField(key).getText() ?? "", key).toBe(value);
    }
    for (const [name, value] of Object.entries(fields.checkboxes ?? {})) {
      const key = `${prefix}.${name}`;
      const field = form.getCheckBox(key);
      const actual = typeof value === "string" ? field.acroField.dict.get(PDFName.of("V"))?.toString().slice(1) : field.isChecked();
      expect(actual, key).toBe(value);
    }
  };
}
for (const state of states) {
  pdfTest([...keys, "f1040x", ...stateKeys[state].map((k) => `states/${k}`)])(
    `${state} issues official amendment PDFs with the corrected federal columns`,
    async () => {
      const { corrected, details, report, before, after } = amendment(state, 1, "wholeDollar");
      const packet = await generateAmendmentPacket(corrected, details, async (key) => load(key));
      expect(packet.statePackets).toMatchObject([{ code: state, tier: "official", fallback: false, templateKeys: stateKeys[state] }]);
      const check = await readback(packet.pdf);
      check("f1040x", mapForm1040XFields(report));
      const stateCheck = await readback(packet.statePackets[0]!.pdf);
      const st = report.states[0]!;
      if (state === "CA") stateCheck("ca_schx", mapCaSchXFields(after.state, st, report));
      if (state === "NY") stateCheck("ny_it201x", mapNyIt201XFields(corrected, after.state, after, st, report));
      if (state === "NJ") stateCheck("nj_1040x", mapNj1040XFields(corrected, before.state, after.state, st, report));
    },
    90000,
  );
}
for (const state of states) {
  const key = { CA: "ca_540", NY: "ny_it201", NJ: "nj_1040" }[state];
  for (const mode of ["wholeDollar", "cents"] as const) {
    pdfTest([...keys, `states/${key}`])(
      `round-trips every mapped federal and ${state} field in ${mode}`,
      async () => {
        const input = current(15000000, state, true, mode),
          result = calculateReturn(input);
        const templates = Object.fromEntries(keys.map((k) => [k, load(k)]));
        const filled = await fillOfficialIrsForms(
          input,
          result,
          { ...templates, stateTemplates: { [key]: load(`states/${key}`) } },
          { strict: true },
        );
        const check = await readback(filled.pdf);
        check("f1040", mapForm1040Fields(input, result, new Set(filled.attachedForms)));
        check("f1040s1", mapSchedule1Fields(input, result));
        check("f1040s2", mapSchedule2Fields(input, result));
        check("f1040s3", mapSchedule3Fields(input, result));
        check("f1040sd", mapScheduleDFields(input, result));
        const f = result.federal;
        const fmt = (n: number) => formatIrsDollarString(n, mode);
        check("f1040", {
          text: {
            [FORM_1040_FIELDS.line1aWages]: fmt(f.wagesCents),
            [FORM_1040_FIELDS.line11aAgi]: fmt(f.agiCents),
            [FORM_1040_FIELDS.line24TotalTax]: fmt(f.totalTaxCents),
          },
        });
        check("f1040s1", { text: { [SCHEDULE_1_FIELDS.line3BusinessIncome]: fmt(f.scheduleCNetProfitCents) } });
        check("f1040s2", { text: { [SCHEDULE_2_FIELDS.line4SelfEmploymentTax]: fmt(f.seTaxCents) } });
        check("f1040s3", { text: { [SCHEDULE_3_FIELDS.line6bPriorYearMinimumTaxCredit]: fmt(f.priorYearAmtCreditUsedCents) } });
        check("f1040sd", { text: { [SCHEDULE_D_FIELDS.line16CombinedGainLoss]: fmt(f.scheduleD.combinedCapitalGainLossCents) } });
        const plan = planStatePdfExports(input, result)[0]!;
        expect(plan.code).toBe(state);
        expect(plan.specs.length).toBeGreaterThan(0);
        for (const spec of plan.specs) check(spec.key, spec.mapFields(input, plan.stateReturn, result, plan.residency));
      },
      90000,
    );
  }
}

it("preserves adjusted basis and taxable gains under lot reordering and cent changes", () => {
  fc.assert(
    fc.property(fc.integer({ min: -9999, max: 9999 }), fc.boolean(), (delta, reverse) => {
      const input = current(15000000);
      const replacement = input.capitalLots.find((l) => l.description === "XYZ")!;
      replacement.proceedsCents += delta;
      if (reverse) input.capitalLots.reverse();
      const result = calculateReturn(input);
      const txf = exportTxf(input, result);
      reconcileTxfExport(input, result, txf);
      const { capitalLots } = parseTxf(txf, { exportVerification: true });
      expect(capitalLots).toHaveLength(3);
      expect(capitalLots.filter((l) => l.description === "XYZ")).toMatchObject([{ costBasisCents: 153456, proceedsCents: 345678 + delta }]);
      const realized = sumSafeCents(capitalLots.flatMap((l) => [l.proceedsCents, -l.costBasisCents, l.washSaleDisallowedCents]));
      expect(realized).toBe(result.federal.scheduleD.combinedCapitalGainLossCents + source.federal.scheduleD.capitalLossCarryforwardCents);
    }),
    { numRuns: 24 },
  );
});
