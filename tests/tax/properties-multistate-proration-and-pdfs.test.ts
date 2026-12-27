import { ParseSpeeds, PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { FORM_1040_FIELDS, FORM_8949_TOTAL_FIELDS, SCHEDULE_B_FIELDS, SCHEDULE_D_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { OR_40N_FIELDS } from "../../src/export/states/pynr-or-field-maps.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { CA_540NR_FIELDS, NC_D400_FIELDS, NC_SCHEDULE_PN_FIELDS } from "../../src/export/states/state-field-maps.js";
import { loadOfficialStateTemplate } from "../../src/server/ingest/templates.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, US_STATE_CODES } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/apportionment.js";
import {
  computeMoveDateProration,
  daysInTaxYear,
  isoDateFromDayOfYear,
  summarizePartYearAllocation,
  validatePartYearMoveDates,
} from "../../src/tax/states/move-dates.js";
import { statePdfExportLabel, statePdfExportTier } from "../../src/tax/states/pdf-tier.js";
import { CALCULATED_STATES, NO_INCOME_TAX_STATES } from "../../src/tax/states/registry.js";
import { setStateEstimatedPaymentCents, stateEstimatedPaymentCents } from "../../src/ui/shared/return-guide.js";
import { runProperty } from "../helpers/property-harness.js";

async function makeTemplate(label: string, fields: string[] = [], boxes: string[] = [], radios: Record<string, string[]> = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText(label, { x: 40, y: 740, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
  const form = doc.getForm();
  for (const [i, n] of fields.entries()) form.createTextField(n).addToPage(page, { x: 40, y: 690 - i * 24, width: 180, height: 18 });
  for (const [i, n] of boxes.entries()) form.createCheckBox(n).addToPage(page, { x: 240, y: 690 - i * 24, width: 14, height: 14 });
  for (const [i, [n, opts]] of Object.entries(radios).entries()) {
    const g = form.createRadioGroup(n);
    for (const [j, o] of opts.entries()) g.addOptionToPage(o, page, { x: 280 + j * 18, y: 690 - i * 24, width: 12, height: 12 });
  }
  return doc.save();
}

async function makeFederalTemplates(): Promise<OfficialIrsTemplates> {
  return {
    f1040: await makeTemplate("F1040", [FORM_1040_FIELDS.line1aWages]),
    f1040sb: await makeTemplate("SCHB", [SCHEDULE_B_FIELDS.part1Line4TaxableInterest]),
    f1040sd: await makeTemplate("SCHD", [SCHEDULE_D_FIELDS.line7NetShortTerm]),
    f8949: await makeTemplate("F8949", [FORM_8949_TOTAL_FIELDS.part1Proceeds, FORM_8949_TOTAL_FIELDS.part2Proceeds]),
  };
}

function makeBaseInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "cents",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: 12_000_000,
        box2FedWithheldCents: 1_800_000,
        state: "NC",
        box16StateWagesCents: 6_000_000,
        box17StateWithheldCents: 250_000,
      },
    ],
    form1099Ints: [],
    form1099Divs: [],
    capitalLots: [],
    ...overrides,
  };
}

describe("inline multi-state move-date proration", () => {
  it("computes inclusive residentDays and apportionmentRatio for regular and leap years", () => {
    expect(daysInTaxYear(2025)).toBe(365);
    expect(daysInTaxYear(2024)).toBe(366);

    const ncHalf = computeMoveDateProration("2025-01-01", "2025-06-30", 2025);
    expect(ncHalf).toEqual({ ok: true, residentDays: 181, totalDays: 365, apportionmentRatio: 0.49589 });

    const caHalf = computeMoveDateProration("2025-07-01", "2025-12-31", 2025);
    expect(caHalf).toEqual({ ok: true, residentDays: 184, totalDays: 365, apportionmentRatio: 0.50411 });

    const leapFull = computeMoveDateProration("2024-01-01", "2024-12-31", 2024);
    expect(leapFull).toEqual({ ok: true, residentDays: 366, totalDays: 366, apportionmentRatio: 1 });
  });

  it("rejects out-of-year, inverted, and overlapping part-year move date ranges", () => {
    const outOfYear = computeMoveDateProration("2024-12-15", "2025-06-30", 2025);
    expect(outOfYear.ok).toBe(false);
    if (!outOfYear.ok) expect(outOfYear.error).toContain("2025");

    const inverted = computeMoveDateProration("2025-08-01", "2025-07-01", 2025);
    expect(inverted.ok).toBe(false);
    if (!inverted.ok) expect(inverted.error).toContain("on or after");

    const overlapValidation = validatePartYearMoveDates(
      [
        {
          state: "NC",
          residency: "part_year",
          startDate: "2025-01-01",
          endDate: "2025-07-15",
          residentDays: 196,
          apportionmentRatio: 0.536986,
        },
        {
          state: "CA",
          residency: "part_year",
          startDate: "2025-07-01",
          endDate: "2025-12-31",
          residentDays: 184,
          apportionmentRatio: 0.50411,
        },
      ],
      2025,
    );
    expect(overlapValidation.hasErrors).toBe(true);
    expect(overlapValidation.overlaps).toHaveLength(1);
    expect(overlapValidation.byState.NC).toContain("CA");
    expect(overlapValidation.byState.CA).toContain("NC");
  });

  it("persists residentDays from move dates and feeds exact day counts into statutory state modules", () => {
    const ranges = [
      { state: "VA", startDate: "2025-01-01", endDate: "2025-06-30" },
      { state: "MA", startDate: "2025-07-01", endDate: "2025-12-31" },
    ] as const;
    const partYearStates = ranges.map(({ state, startDate, endDate }) => {
      const proration = computeMoveDateProration(startDate, endDate, 2025);
      if (!proration.ok) throw new Error(proration.error);
      return {
        state,
        residency: "part_year" as const,
        startDate,
        endDate,
        residentDays: proration.residentDays,
        apportionmentRatio: proration.apportionmentRatio,
      };
    });
    const draft = makeBaseInput({ state: "VA", partYearStates });

    expect(partYearStates.map((entry) => entry.residentDays)).toEqual([181, 184]);
    expect(TaxReturnInputSchema.safeParse(draft).success).toBe(true);

    const summary = summarizePartYearAllocation(partYearStates, 2025);
    expect(summary.isBalanced).toBe(true);
    expect(summary.totalResidentDays).toBe(365);

    const calc = calculateReturn(draft);
    expect(calc.invariants).toEqual([]);
    const vaRow = calc.stateReturns!.find((r) => r.code === "VA")!;
    const maRow = calc.stateReturns!.find((r) => r.code === "MA")!;
    expect(vaRow.warnings.some((w) => w.message.includes("residentDays"))).toBe(false);
    expect(maRow.warnings.some((w) => w.message.includes("residentDays"))).toBe(false);
  });

  it("Property: contiguous move-date ranges partition the year and never double-count resident days", () => {
    runProperty({
      name: "move-date partition",
      runs: 60,
      baseSeed: 0x0d0d_2025,
      generate: (rng) => {
        const taxYear = rng.pick([2024, 2025, 2026] as const);
        const totalDays = daysInTaxYear(taxYear);
        const stateCount = rng.int(2, 3);
        const cuts = new Set<number>();
        while (cuts.size < stateCount - 1) cuts.add(rng.int(1, totalDays - 1));
        const boundaries = [0, ...[...cuts].sort((a, b) => a - b), totalDays];
        const states = rng.shuffle(["NC", "CA", "MD", "MA"] as const).slice(0, stateCount);
        return {
          taxYear,
          states,
          entries: states.map((state, index) => {
            const startDate = isoDateFromDayOfYear(taxYear, boundaries[index]! + 1);
            const endDate = isoDateFromDayOfYear(taxYear, boundaries[index + 1]!);
            const proration = computeMoveDateProration(startDate, endDate, taxYear);
            if (!proration.ok) throw new Error(proration.error);
            return {
              state,
              residency: "part_year" as const,
              startDate,
              endDate,
              residentDays: proration.residentDays,
              apportionmentRatio: proration.apportionmentRatio,
            };
          }),
        };
      },
      check: ({ taxYear, states, entries }) => {
        const totalDays = daysInTaxYear(taxYear);
        const daySum = entries.reduce((sum, entry) => sum + entry.residentDays, 0);
        const ratioSum = entries.reduce((sum, entry) => sum + entry.apportionmentRatio, 0);
        expect(daySum).toBe(totalDays);
        expect(Math.abs(ratioSum - 1)).toBeLessThanOrEqual(1e-5);
        expect(entries.every((entry) => entry.apportionmentRatio > 0 && entry.apportionmentRatio <= 1)).toBe(true);

        const result = calculateReturn(makeBaseInput({ taxYear, state: states[0], partYearStates: entries }));
        expect(result.invariants).toEqual([]);
        expect(result.stateReturns).toHaveLength(entries.length);
        expect(result.stateReturns!.reduce((sum, row) => sum + row.apportionmentRatio, 0)).toBeLessThanOrEqual(1.0005);
        expect(result.stateReturns!.every((row) => row.taxableIncomeCents >= 0)).toBe(true);
        expect(result.warnings.some((warning) => warning.code === "STATE_APPORTIONMENT_INCOMPLETE")).toBe(false);
      },
    });
  });

  it("Property: allocating more resident days never lowers a state's share", () => {
    runProperty({
      name: "move-date monotonicity",
      runs: 80,
      baseSeed: 0x0d0d_2026,
      generate: (rng) => {
        const taxYear = rng.pick([2024, 2025, 2026] as const);
        const totalDays = daysInTaxYear(taxYear);
        const startDoy = rng.int(1, totalDays - 1);
        const endDoy = rng.int(startDoy, totalDays - 1);
        return { taxYear, startDoy, endDoy, extraDays: totalDays - endDoy };
      },
      check: ({ taxYear, startDoy, endDoy, extraDays }) => {
        const startDate = isoDateFromDayOfYear(taxYear, startDoy);
        const shortRange = computeMoveDateProration(startDate, isoDateFromDayOfYear(taxYear, endDoy), taxYear);
        const longRange = computeMoveDateProration(startDate, isoDateFromDayOfYear(taxYear, endDoy + extraDays), taxYear);
        expect(shortRange.ok && longRange.ok).toBe(true);
        if (!shortRange.ok || !longRange.ok) return;
        expect(longRange.residentDays - shortRange.residentDays).toBe(extraDays);
        expect(longRange.apportionmentRatio).toBeGreaterThanOrEqual(shortRange.apportionmentRatio);
        expect(longRange.apportionmentRatio).toBeLessThanOrEqual(1);
      },
    });
  });

  it("handles single-day, full-year, leap-year, zero-income, and negative Schedule C allocations", () => {
    const oneDay = computeMoveDateProration("2025-06-15", "2025-06-15", 2025);
    expect(oneDay).toEqual({ ok: true, residentDays: 1, totalDays: 365, apportionmentRatio: 0.00274 });
    expect(computeMoveDateProration("2024-01-01", "2024-12-31", 2024)).toEqual({
      ok: true,
      residentDays: 366,
      totalDays: 366,
      apportionmentRatio: 1,
    });
    const empty = computeMoveDateProration("", "", 2025);
    expect(empty.ok).toBe(false);

    const zeroIncomeState = calculateReturn(
      makeBaseInput({
        partYearStates: [
          { state: "NC", residency: "full_year" },
          { state: "CA", residency: "nonresident", stateSourceIncomeCents: 0 },
        ],
      }),
    );
    expect(zeroIncomeState.invariants).toEqual([]);
    expect(zeroIncomeState.stateReturns!.find((row) => row.code === "CA")!.taxableIncomeCents).toBe(0);
    expect(zeroIncomeState.stateReturns!.find((row) => row.code === "CA")!.apportionmentRatio).toBe(0);

    const negativeScheduleC = calculateReturn({
      ...makeBaseInput({
        state: "NC",
        w2s: [
          {
            id: "w",
            owner: "primary",
            employer: "Acme",
            state: "NC",
            box1WagesCents: 2_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
      }),
      partYearStates: [
        { state: "NC", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.49589 },
        { state: "CA", residency: "part_year", startDate: "2025-07-01", endDate: "2025-12-31", apportionmentRatio: 0.50411 },
      ],
      scheduleCNetProfitCents: -2_000_000,
    });
    expect(negativeScheduleC.invariants).toEqual([]);
    expect(negativeScheduleC.stateReturns!.every((row) => row.taxableIncomeCents >= 0)).toBe(true);
  });

  it("refuses to compute overlapping part-year move dates instead of double-counting the year", () => {
    const input = makeBaseInput({
      partYearStates: [
        { state: "NC", residency: "part_year", startDate: "2025-01-01", endDate: "2025-12-31", apportionmentRatio: 1 },
        { state: "CA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-12-31", apportionmentRatio: 1 },
      ],
    });
    expect(validatePartYearMoveDates(input.partYearStates!, 2025).hasErrors).toBe(true);
    const result = calculateReturn(input);
    expect(result.stateReturns).toEqual([]);
    expect(result.warnings.some((warning) => warning.code === "STATE_APPORTIONMENT_INCOMPLETE")).toBe(true);
    expect(result.invariants).toEqual([]);
  });
});

describe("per-state estimated payments across all 51 jurisdictions", () => {
  it("Property: estimated payments change only the calculated state that owns the payment", () => {
    let cursor = 0;
    runProperty({
      name: "all-state estimated payments",
      runs: US_STATE_CODES.length,
      baseSeed: 0x51e5_0001,
      generate: (rng) => ({ state: US_STATE_CODES[cursor++ % US_STATE_CODES.length]!, estimatedCents: rng.cents(500, 5_000) }),
      check: ({ state, estimatedCents }) => {
        const base = makeBaseInput({ state });
        const withEst = setStateEstimatedPaymentCents(base, state, estimatedCents);
        expect(stateEstimatedPaymentCents(withEst, state)).toBe(estimatedCents);
        expect(TaxReturnInputSchema.safeParse(withEst).success).toBe(true);

        const baseRes = calculateReturn(base);
        const estRes = calculateReturn(withEst);
        expect(estRes.invariants).toEqual([]);
        const baseNet = baseRes.state.refundCents - baseRes.state.amountOwedCents;
        const estNet = estRes.state.refundCents - estRes.state.amountOwedCents;
        if (CALCULATED_STATES.includes(state)) {
          expect(estRes.state.estimatedPaymentsCents).toBe(estimatedCents);
          expect(estNet - baseNet).toBe(estimatedCents);
        } else {
          expect(NO_INCOME_TAX_STATES).toContain(state);
          expect(estRes.state.estimatedPaymentsCents).toBe(0);
          expect(estNet).toBe(baseNet);
          expect(estRes.warnings.some((warning) => warning.code === "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED")).toBe(true);
        }
      },
    });
  });

  it("maps each state's estimated payment only to that state and reconciles multi-state totals", () => {
    const payments = { NC: 100_000, CA: 200_000, OR: 300_000, TX: 400_000 } as const;
    const input = makeBaseInput({
      state: "NC",
      partYearStates: [
        { state: "NC", residency: "full_year" },
        { state: "CA", residency: "nonresident", apportionmentRatio: 0.5 },
        { state: "OR", residency: "nonresident", apportionmentRatio: 0.5 },
      ],
      stateEstimatedPaymentsCents: { ...payments },
    });
    const base = calculateReturn({ ...input, stateEstimatedPaymentsCents: undefined });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.stateReturns!.map((row) => [row.code, row.estimatedPaymentsCents])).toEqual([
      ["NC", payments.NC],
      ["CA", payments.CA],
      ["OR", payments.OR],
    ]);
    expect(result.stateReturns!.every((row) => row.code !== "TX")).toBe(true);
    expect(summarizeMultiStateReturns(result.stateReturns!).totalEstimatedPaymentsCents).toBe(payments.NC + payments.CA + payments.OR);
    expect(result.federal.estimatedPaymentsCents).toBe(0);
    expect(
      result.warnings.some((warning) => warning.code === "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED" && warning.message.includes("TX")),
    ).toBe(true);
    for (const row of result.stateReturns!) {
      const before = base.stateReturns!.find((candidate) => candidate.code === row.code)!;
      const delta = row.refundCents - row.amountOwedCents - (before.refundCents - before.amountOwedCents);
      expect(delta).toBe((payments as Record<string, number>)[row.code]!);
    }
  });

  it("does not turn an estimated payment into a refund in a state without an income tax return", () => {
    const result = calculateReturn(makeBaseInput({ state: "FL", stateEstimatedPaymentsCents: { FL: 500_000 } }));
    expect(result.state.status).toBe("no_income_tax");
    expect(result.state.estimatedPaymentsCents).toBe(0);
    expect(result.state.refundCents).toBe(0);
    expect(result.state.warnings.some((warning) => warning.code === "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED")).toBe(true);
    expect(result.warnings.some((warning) => warning.code === "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED")).toBe(true);
  });

  it("preserves backward compatibility with legacy ncEstimatedPaymentsCents snapshots", () => {
    const legacy = makeBaseInput({ state: "NC", ncEstimatedPaymentsCents: 350_000 });
    expect(stateEstimatedPaymentCents(legacy, "NC")).toBe(350_000);
    const result = calculateReturn(legacy);
    expect(result.state.estimatedPaymentsCents).toBe(350_000);
  });
});

describe("tiered state PDF export and AcroForm registry", () => {
  it("classifies priority states as Official PDF and remaining states as Filing worksheet PDF", () => {
    const priorityCodes = [
      ...(["NC", "CA", "NY", "NJ", "VA", "MA", "IL", "PA", "OH", "GA", "MI", "CO", "AZ", "MD"] as const),
      ...(["IN", "WI", "MN", "UT", "IA", "KS", "LA", "KY", "OR", "AR", "ID", "DC", "MT"] as const),
    ];
    for (const code of priorityCodes) {
      expect(statePdfExportTier(code)).toBe("official");
      expect(statePdfExportLabel(code)).toBe("Official PDF");
    }
    for (const code of ["WV"] as const) {
      expect(statePdfExportTier(code)).toBe("worksheet");
      expect(statePdfExportLabel(code)).toBe("Filing worksheet PDF");
    }
    expect(OFFICIAL_STATE_FORM_TEMPLATE_KEYS).toContain("nc_d400_pn");
    expect(OFFICIAL_STATE_FORM_TEMPLATE_KEYS).toContain("ca_540nr");
  });

  it("supports official AcroForm export for all 38 AcroForm-capable states across full-year, part-year, and nonresident filers", () => {
    for (const code of [
      "PA",
      "OH",
      "GA",
      "MI",
      "CO",
      "OR",
      "MO",
      "AL",
      "LA",
      "OK",
      "IA",
      "KS",
      "ID",
      "HI",
      "NE",
      "MT",
      "DE",
      "AR",
      "VT",
      "MS",
      "ND",
      "RI",
      "ME",
    ] as const) {
      for (const residency of ["full_year", "part_year", "nonresident"] as const) {
        expect(statePdfExportTier(code, residency)).toBe("official");
        expect(statePdfExportLabel(code, residency)).toBe("Official PDF");
      }
    }
  });

  it("fills official state AcroForm PDFs for priority states and attaches worksheets for other calculated states", async () => {
    const input = makeBaseInput({
      state: "NC",
      partYearStates: [
        {
          state: "NC",
          residency: "part_year",
          startDate: "2025-01-01",
          endDate: "2025-06-30",
          residentDays: 181,
          apportionmentRatio: 0.49589,
        },
        {
          state: "CA",
          residency: "part_year",
          startDate: "2025-07-01",
          endDate: "2025-12-31",
          residentDays: 184,
          apportionmentRatio: 0.50411,
        },
        { state: "OR", residency: "nonresident", apportionmentRatio: 0.1 },
      ],
      stateEstimatedPaymentsCents: { NC: 250_000, CA: 320_000, OR: 20_000 },
    });
    const result = calculateReturn(input);
    const plans = planStatePdfExports(input, result);
    expect(plans.map((p) => p.code)).toEqual(["NC", "CA", "OR"]);

    const federalTemplates = await makeFederalTemplates();
    const pnCheckboxes: string[] = [NC_SCHEDULE_PN_FIELDS.partYearBox, NC_SCHEDULE_PN_FIELDS.nonresidentBox];
    const pnTextFields = Object.values(NC_SCHEDULE_PN_FIELDS).filter((f) => !pnCheckboxes.includes(f));
    const orEntries = Object.entries(OR_40N_FIELDS);
    const orText = orEntries.filter(([k]) => !k.endsWith("Checkbox")).map(([, v]) => v);
    const orBoxes = orEntries.filter(([k]) => k.endsWith("Checkbox")).map(([, v]) => v);
    const stateTemplates: Partial<Record<OfficialStateTemplateKey, Uint8Array>> = {
      nc_d400: await makeTemplate("NC-D400", Object.values(NC_D400_FIELDS)),
      nc_d400_pn: await makeTemplate("NC-PN", pnTextFields, pnCheckboxes),
      ca_540nr: await makeTemplate("CA-540NR", Object.values(CA_540NR_FIELDS), [], { "540NR_form_1029 RB": ["Line 1 . Single."] }),
      or_40n: await makeTemplate("OR-40-N", orText, orBoxes, { "or-40_n_p1_35": ["Choice1", "Choice2"] }),
    };

    const filled = await fillOfficialIrsForms(input, result, { ...federalTemplates, stateTemplates });
    expect(filled.stateExports).toEqual([
      { code: "NC", tier: "official", formName: expect.stringContaining("NC D-400"), templateKeys: ["nc_d400", "nc_d400_pn"] },
      { code: "CA", tier: "official", formName: expect.stringContaining("540NR"), templateKeys: ["ca_540nr"] },
      { code: "OR", tier: "official", formName: expect.stringContaining("OR"), templateKeys: ["or_40n"] },
    ]);
    expect(filled.stateForms?.nc_d400 instanceof Uint8Array).toBe(true);
    expect(filled.stateForms?.nc_d400_pn instanceof Uint8Array).toBe(true);
    expect(filled.stateForms?.ca_540nr instanceof Uint8Array).toBe(true);
    expect(filled.stateForms?.or_40n instanceof Uint8Array).toBe(true);

    const mergedDoc = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const form = mergedDoc.getForm();
    expect(form.getTextField(`nc_d400_pn.${NC_SCHEDULE_PN_FIELDS.line24Percentage}`).getText()).toBe("0.4959");
    expect(form.getTextField(`ca_540nr.${CA_540NR_FIELDS.estimatedPayments}`).getText()).toBe("3200");
  });

  it("exports Schedule PN when there are federal adjustments, North Carolina additions and Social Security", async () => {
    const input = makeBaseInput({
      state: "NC",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 6_000_000, box2FedWithheldCents: 900_000, state: "NC" }],
      studentLoanInterest: { interestPaidCents: 200_000 },
      ssa1099s: [{ box5NetBenefitsCents: 1_000_000, recipient: "primary" }],
      ncScheduleSAdditionsCents: 300_000,
      partYearStates: [{ state: "NC", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 }],
    });
    const result = calculateReturn(input);
    expect(result.federal.agiCents).toBeLessThan(result.federal.totalIncomeCents);
    const pnCheckboxes: string[] = [NC_SCHEDULE_PN_FIELDS.partYearBox, NC_SCHEDULE_PN_FIELDS.nonresidentBox];
    const pnTextFields = Object.values(NC_SCHEDULE_PN_FIELDS).filter((f) => !pnCheckboxes.includes(f));
    const stateTemplates = {
      nc_d400: await makeTemplate("NC-D400", Object.values(NC_D400_FIELDS)),
      nc_d400_pn: await makeTemplate("NC-PN", pnTextFields, pnCheckboxes),
    };
    const filled = await fillOfficialIrsForms(input, result, { ...(await makeFederalTemplates()), stateTemplates });
    const form = (await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    const allIncomeCents = result.federal.totalIncomeCents + 300_000 - (result.federal.socialSecurityTaxableCents ?? 0);
    expect(form.getTextField(`nc_d400_pn.${NC_SCHEDULE_PN_FIELDS.line23AllIncome}`).getText()).toBe(
      String(Math.round(allIncomeCents / 100)),
    );
  });

  it("falls back to structured state worksheet with visible notice when an official state template is unavailable", async () => {
    const input = makeBaseInput({ state: "CA", stateEstimatedPaymentsCents: { CA: 150_000 } });
    const result = calculateReturn(input);
    const federalTemplates = await makeFederalTemplates();

    const filled = await fillOfficialIrsForms(input, result, federalTemplates);
    expect(filled.stateExports).toEqual([
      { code: "CA", tier: "worksheet", formName: expect.stringContaining("540"), templateKeys: [], fallback: true },
    ]);
    expect(filled.warnings.some((w) => w.includes("unavailable") && w.includes("filing worksheet"))).toBe(true);

    const { pdf: packetBytes } = await generateValidatedFilingPacket(result, {
      input,
      officialTemplates: federalTemplates,
      loadStateTemplate: async () => undefined,
    });
    const packetDoc = await PDFDocument.load(packetBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(packetDoc.getPageCount()).toBeGreaterThanOrEqual(5);

    const missingTemplate = await loadOfficialStateTemplate(
      { LOAD_OFFICIAL_STATE_TEMPLATE: async () => undefined },
      "https://example.com/api/export/pdf",
      2025,
      "ca_540",
    );
    expect(missingTemplate).toBeUndefined();
  });
});
