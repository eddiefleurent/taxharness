import * as fc from "fast-check";
import { expect, it } from "vitest";
import { parseFiledDollarCents } from "../../src/export/acroform-to-filed-packet.js";
import { mapSchedule22026Fields, SCHEDULE_2_2026_FIELDS } from "../../src/export/federal/f1040s2-fields-2026.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { comparablePacketLines, FiledPacketSchema, secondOpinion } from "../../src/tax/index.js";
import { filedOverlay } from "../../src/ui/amend/SecondOpinionPanel.js";
import { mirrorGroups } from "../../src/ui/shared/form-preview-model.js";

function household(n: number, year = 2025) {
  return TaxReturnInputSchema.parse({
    taxYear: year,
    filingStatus: "single",
    state: "NC",
    roundingMode: "cents",
    scheduleA: { stateAndLocalTaxesCents: 100_000 },
    form1099Ints: [{ id: "int", payer: "Secret Bank", box1InterestCents: n }],
    capitalLots: [
      {
        id: "lot",
        source: "1099-b",
        broker: "Synthetic",
        description: "Stock",
        term: "long",
        proceedsCents: 32_000,
        costBasisCents: 10_000,
      },
    ],
  });
}
const line = (amountCents: number) => ({ form: "Schedule B", line: "4", amountCents });
const interest = fc.integer({ min: 1, max: 12_000_000 });
const audit = (input: ReturnType<typeof household>, packet: unknown) =>
  secondOpinion(input, calculateReturn(input), FiledPacketSchema.parse(packet), calculateReturn);
it("matches every projected line on an identical filed return across years", () => {
  fc.assert(
    fc.property(interest, fc.constantFrom(2022, 2023, 2024, 2025, 2026), (n, taxYear) => {
      const input = household(n, taxYear);
      const lines = comparablePacketLines(input, calculateReturn(input));
      expect(new Set(lines.map((row) => row.form))).toEqual(
        new Set([
          "Form 1040",
          "Schedule 1",
          "Schedule 2",
          "Schedule 3",
          "Schedule A",
          "Schedule B",
          "Schedule C",
          "Schedule D",
          "Schedule E",
          "Schedule SE",
          "Form 8949",
          "State",
        ]),
      );
      const report = audit(input, { taxYear, input, inputsConfirmed: true, lines });
      expect(report).toMatchObject({ differences: 0, replayed: true, compared: lines.length });
      expect(report.rows.every((row) => row.status === "match" && row.deltaCents === 0 && row.filedCents === row.replayCents)).toBe(true);
    }),
    { numRuns: 25 },
  );
});
it("separates every injected source change from a formula error, including one cent", () => {
  fc.assert(
    fc.property(interest, fc.integer({ min: 1, max: 1000 }), (n, delta) => {
      const input = household(n);
      const packet = { taxYear: 2025, input, inputsConfirmed: true, lines: [line(n)] };
      expect(audit(household(n + delta), packet).rows[0]).toMatchObject({ status: "input_mismatch", deltaCents: delta, replayCents: n });
      const federal = calculateReturn(input).federal;
      const observed = (id: string, amt: number) => ({ form: "Form 1040", line: id, amountCents: amt });
      const lines = [
        observed("11a", federal.agiCents + delta),
        observed("9", federal.totalIncomeCents),
        observed("10", federal.adjustmentsCents),
      ];
      expect(audit(input, { ...packet, lines }).rows[0]).toMatchObject({
        status: "computation_disagreement",
        deltaCents: -delta,
        worksheet: "Form 1040 9 − 10",
      });
    }),
    { numRuns: 30 },
  );
});
it("skips unverified years, unsupported forms, duplicate aliases and ambiguous state IDs", () => {
  const input = household(500);
  for (const taxYear of [undefined, 2024]) {
    expect(audit(input, { taxYear, input, inputsConfirmed: true, lines: [line(500)] })).toMatchObject({
      compared: 0,
      replayed: false,
      rows: [{ status: "not_compared", workspaceCents: null }],
    });
  }
  const lines = [
    { form: "Other", line: "Private Name", amountCents: 100 },
    { form: "State", line: "XYZ", state: "NY", amountCents: 0 },
    ...["11", "11a"].map((id) => ({ form: "Form 1040", line: id, amountCents: 100 })),
  ];
  const report = audit(input, { taxYear: 2025, lines });
  expect(report.compared).toBe(0);
  expect(JSON.stringify(report)).not.toContain("Private Name");
  expect(FiledPacketSchema.safeParse({ lines: [{ form: "State", line: "12", amountCents: 0 }] }).success).toBe(false);
});
it("does not infer missing replay settings or treat a supplied zero as absent", () => {
  const input = household(500);
  for (const overrides of [
    {},
    { input },
    { input: household(100, 2024), inputsConfirmed: true },
    { input: { ...input, roundingMode: "wholeDollar" }, inputsConfirmed: true },
  ]) {
    expect(audit(input, { taxYear: 2025, lines: [line(0)], ...overrides })).toMatchObject({
      replayed: false,
      rows: [{ status: "unresolved", deltaCents: 500, replayCents: null }],
    });
  }
  for (const invalid of [{ taxYear: 2025 }, { ...input, state: undefined }, { ...input, typo: true }]) {
    expect(FiledPacketSchema.safeParse({ input: invalid, lines: [line(100)] }).success).toBe(false);
  }
});
it("exposes only sanitized observations and neutral findings through the reasoning tool", () => {
  const input = household(500);
  const packet = { taxYear: 2025, input, inputsConfirmed: true, lines: [line(400)] };
  const call = (value: unknown) => dispatchReasoningTool("taxharness_second_opinion", { input, packet: value });
  const response = call(packet);
  expect(response.structuredContent).toMatchObject({
    rows: [{ status: "computation_disagreement", worksheet: null }],
    warnings: expect.arrayContaining([expect.stringContaining("Neither result")]),
  });
  expect(JSON.stringify(response)).not.toContain("Secret Bank");
  for (const invalid of [
    { ...packet, lines: [line(0.01)] },
    { ...packet, lines: Array(501).fill(line(1)) },
    { ...packet, notes: "Secret Bank" },
  ]) {
    const error = call(invalid);
    expect(error.isError).toBe(true);
    expect(JSON.stringify(error)).not.toContain("Secret Bank");
  }
});
it("keeps an incomplete worksheet neutral and rejects an implicit MCP filing status", () => {
  const input = household(500);
  const packet = {
    taxYear: 2025,
    input: { ...input, scheduleA: undefined, itemizedDeductionsCents: 2_000_000 },
    inputsConfirmed: true,
    lines: [line(400)],
  };
  expect(audit(input, packet)).toMatchObject({ replayed: false, rows: [{ status: "unresolved" }] });
  expect(dispatchReasoningTool("taxharness_second_opinion", { input: { ...input, filingStatus: undefined }, packet }).isError).toBe(true);
});

it("keeps self-assessed line 38 penalties outside attribution and verifies filed arithmetic", () => {
  const input = household(500);
  const packet = { taxYear: 2025, input, inputsConfirmed: true };
  const observed = (line: string, amountCents: number) => ({ form: "Form 1040", line, amountCents });
  const report = (payments: number, overpayment?: number, owed?: number, penalty: number | null = 2500) =>
    audit(input, {
      ...packet,
      lines: [
        observed("24", 100_000),
        observed("33", payments),
        ...(overpayment === undefined ? [] : [observed("34", overpayment)]),
        ...(owed === undefined ? [] : [observed("37", owed)]),
        ...(penalty === null ? [] : [observed("38", penalty)]),
      ],
    });
  for (const [payments, overpayment, owed] of [
    [0, 0, 102500],
    [99000, 0, 3500],
    [101000, 1000, 1500],
  ] as const) {
    const result = report(payments, overpayment, owed);
    expect(result.rows.find((row) => row.line === "37")).toMatchObject({
      status: "unresolved",
      replayCents: null,
      deltaCents: null,
      worksheet: null,
    });
    expect(result.warnings.join(" ")).toContain("line 37 reconciles");
  }
  expect(report(200000, 100000).warnings.join(" ")).toContain("line 34 reconciles as gross overpayment");
  expect(report(200000, 97500, 0).warnings.join(" ")).toContain("do not reconcile");
  expect(report(200000, 100000, 5).warnings.join(" ")).not.toContain("line 34 reconciles");
  expect(report(0, 0, 102500, null).warnings.join(" ")).toContain("Enter a zero penalty only if verified");
  expect(report(0, 0, 100000, 0).rows.find((row) => row.line === "37")?.status).toBe("computation_disagreement");

  const neutral = { taxYear: 2025, lines: [observed("34", 0), observed("37", 0), observed("38", 2500)] };
  expect(dispatchReasoningTool("taxharness_second_opinion", { input, packet: neutral }).structuredContent).toMatchObject({
    differences: 0,
    unresolved: 1,
  });
});

it("includes Schedule F farm profit and IRC 1341 credit in comparablePacketLines and matches filed lines", () => {
  fc.assert(
    fc.property(
      fc.constantFrom<2025 | 2026>(2025, 2026),
      fc.integer({ min: 500_000, max: 3_000_000 }),
      fc.integer({ min: 100_000, max: 400_000 }),
      fc.integer({ min: 400_000, max: 1_500_000 }),
      (taxYear, farmSalesCents, farmExpensesCents, ircCreditCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 6_000_000, box2FedWithheldCents: 800_000 }],
          scheduleF: { raisedProductsSalesCents: farmSalesCents, otherFarmExpensesCents: farmExpensesCents },
          irc1341Repayment: { repaidAmountCents: ircCreditCents + 500_000, priorYearTaxReductionCents: ircCreditCents },
        });
        const result = calculateReturn(input);
        const expectedFarmProfit = farmSalesCents - farmExpensesCents;
        expect(result.federal.scheduleF?.line34NetFarmProfitCents).toBe(expectedFarmProfit);
        expect(result.federal.irc1341?.schedule3Line13zCreditCents).toBe(ircCreditCents);

        const projected = comparablePacketLines(input, result);
        const lookup = new Map(projected.map((row) => [`${row.form}::${row.line}`, row.amountCents]));
        expect(lookup.get("Form 1040::8")).toBe(expectedFarmProfit);
        expect(lookup.get("Schedule 1::10")).toBe(expectedFarmProfit);
        expect(lookup.get("Form 1040::31")).toBe(ircCreditCents);
        expect(lookup.get("Schedule 3::15")).toBe(ircCreditCents);

        const filedLines = [
          { form: "Form 1040", line: "8", amountCents: expectedFarmProfit },
          { form: "Schedule 1", line: "10", amountCents: expectedFarmProfit },
          { form: "Form 1040", line: "31", amountCents: ircCreditCents },
          { form: "Schedule 3", line: "15", amountCents: ircCreditCents },
        ];
        const report = secondOpinion(
          input,
          result,
          FiledPacketSchema.parse({ taxYear, input, inputsConfirmed: true, lines: filedLines }),
          calculateReturn,
        );
        expect(report).toMatchObject({ compared: 4, differences: 0, unresolved: 0 });
        expect(report.rows.every((row) => row.status === "match" && row.deltaCents === 0)).toBe(true);
      },
    ),
    { numRuns: 20 },
  );
});

it("emits year-aware Schedule 2 lines and attaches filedOverlay to matching preview rows", () => {
  fc.assert(
    fc.property(
      fc.constantFrom<2024 | 2025 | 2026>(2024, 2025, 2026),
      fc.integer({ min: 22_000_000, max: 30_000_000 }),
      fc.integer({ min: 1_500_000, max: 5_000_000 }),
      fc.integer({ min: 1_000_000, max: 4_000_000 }),
      fc.integer({ min: 20_000, max: 150_000 }),
      (taxYear, wagesCents, seProfitCents, interestCents, uncollectedFicaCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Corp",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 4_000_000,
              box3SsWagesCents: Math.min(wagesCents, 18_450_000),
              box5MedicareWagesCents: wagesCents,
              box12: [{ code: "A", amountCents: uncollectedFicaCents }],
            },
          ],
          scheduleCNetProfitCents: seProfitCents,
          form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: interestCents }],
        });
        const result = calculateReturn(input);
        const f = result.federal;
        expect(f.niitCents).toBeGreaterThan(0);
        expect(f.additionalMedicareTaxCents).toBeGreaterThan(0);
        expect(f.uncollectedFicaTaxCents).toBe(uncollectedFicaCents);

        const projected = comparablePacketLines(input, result);
        const sch2Rows = projected.filter((row) => row.form === "Schedule 2");
        const sch2Keys = sch2Rows.map((row) => row.line);
        expect(new Set(sch2Keys).size).toBe(sch2Keys.length);
        const sch2Map = new Map(sch2Rows.map((row) => [row.line, row.amountCents]));

        if (taxYear >= 2026) {
          expect(sch2Map.get("6")).toBe(f.niitCents);
          const seMed = sch2Map.get("11") ?? -1;
          const wageMed = sch2Map.get("17b") ?? -1;
          expect(seMed).toBeGreaterThan(0);
          expect(wageMed).toBeGreaterThan(0);
          expect(seMed + wageMed).toBe(f.additionalMedicareTaxCents);
          expect(sch2Map.get("17c")).toBe(uncollectedFicaCents);
          expect(sch2Map.has("12")).toBe(false);
          expect(sch2Map.has("13")).toBe(false);
        } else {
          expect(sch2Map.get("11")).toBe(f.additionalMedicareTaxCents);
          expect(sch2Map.get("12")).toBe(f.niitCents);
          expect(sch2Map.get("13")).toBe(uncollectedFicaCents);
          expect(sch2Map.has("6")).toBe(false);
          expect(sch2Map.has("17b")).toBe(false);
          expect(sch2Map.has("17c")).toBe(false);
        }

        const expectedKeys = taxYear >= 2026 ? ["6", "11", "17b", "17c"] : ["11", "12", "13"];
        const filedLines = [
          { form: "Form 1040", line: "8", amountCents: seProfitCents },
          { form: "Schedule 1", line: "10", amountCents: seProfitCents },
          ...expectedKeys.map((lineId) => ({ form: "Schedule 2", line: lineId, amountCents: sch2Map.get(lineId) ?? 0 })),
        ];
        const report = secondOpinion(
          input,
          result,
          FiledPacketSchema.parse({ taxYear, input, inputsConfirmed: true, lines: filedLines }),
          calculateReturn,
        );
        expect(report).toMatchObject({ compared: filedLines.length, differences: 0, unresolved: 0 });
        expect(report.rows.every((row) => row.status === "match")).toBe(true);

        const groups = mirrorGroups(result, input);
        const sch2Entries = groups.find((group) => group.form === "Schedule 2")?.entries ?? [];
        for (const lineId of expectedKeys) {
          const entry = sch2Entries.find((item) => item.line === lineId);
          expect(entry).not.toBeUndefined();
          if (entry) {
            expect(filedOverlay(entry, report, result)).toMatchObject({ form: "Schedule 2", line: lineId, status: "match" });
          }
        }
      },
    ),
    { numRuns: 15 },
  );
});

it("excludes spouse W-2 Medicare wages from the 2026 MFS Additional Medicare Tax split and matches Schedule 2 PDF", () => {
  const mfsThreshold = 12_500_000n;
  const roundRat = (amount: bigint, num: bigint, den: bigint, wholeDollar: boolean) => {
    const unit = wholeDollar ? 100n : 1n;
    const denom = den * unit;
    return ((amount * num + denom / 2n) / denom) * unit;
  };
  const pdfCents = (values: Record<string, string>, key: string) => {
    const raw = values[key];
    return typeof raw === "string" && raw.trim() ? (parseFiledDollarCents(raw) ?? -1) : 0;
  };
  fc.assert(
    fc.property(
      fc.constantFrom<"cents" | "wholeDollar">("cents", "wholeDollar"),
      fc.integer({ min: 0, max: 25_000_000 }),
      fc.integer({ min: 13_000_000, max: 30_000_000 }),
      fc.integer({ min: 1_000_000, max: 25_000_000 }),
      fc.integer({ min: 0, max: 20_000_000 }),
      (roundingMode, primaryW2Cents, spouseW2Cents, primarySeCents, spouseRrtaCents) => {
        const wholeDollar = roundingMode === "wholeDollar";
        const unit = wholeDollar ? 100n : 1n;
        const roundLine = (value: number) => Number(((BigInt(value) + unit / 2n) / unit) * unit);
        const input = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "mfs",
          state: "none",
          roundingMode,
          w2s: [
            ...(primaryW2Cents > 0
              ? [
                  {
                    id: "p1",
                    owner: "primary",
                    employer: "Primary Co",
                    box1WagesCents: primaryW2Cents,
                    box2FedWithheldCents: 0,
                    box3SsWagesCents: Math.min(primaryW2Cents, 18_450_000),
                    box5MedicareWagesCents: primaryW2Cents,
                  },
                ]
              : []),
            {
              id: "s1",
              owner: "spouse",
              employer: "Spouse Co",
              box1WagesCents: spouseW2Cents,
              box2FedWithheldCents: 0,
              box5MedicareWagesCents: spouseW2Cents,
              rrtaCompensationCents: spouseRrtaCents,
            },
          ],
          scheduleCNetProfitCents: primarySeCents,
        });
        const result = calculateReturn(input);
        const pWages = BigInt(roundLine(primaryW2Cents));
        const pSe = BigInt(roundLine(primarySeCents));
        const seNet = roundRat(pSe, 9235n, 10_000n, wholeDollar);
        const wageExcess = pWages > mfsThreshold ? pWages - mfsThreshold : 0n;
        const remaining = mfsThreshold > pWages ? mfsThreshold - pWages : 0n;
        const seExcess = seNet > remaining ? seNet - remaining : 0n;
        const expectedWageMed = Number(roundRat(wageExcess, 9n, 1000n, wholeDollar));
        const expectedSeMed = Number(roundRat(seExcess, 9n, 1000n, wholeDollar));

        const projected = comparablePacketLines(input, result).filter((row) => row.form === "Schedule 2");
        const sch2Map = new Map(projected.map((row) => [row.line, row.amountCents]));
        expect(sch2Map.get("11")).toBe(expectedSeMed);
        expect(sch2Map.get("17b")).toBe(expectedWageMed);

        const pdf = mapSchedule22026Fields(input, result);
        const pdfL11 = pdfCents(pdf.text, SCHEDULE_2_2026_FIELDS.line11AdditionalMedicareSeTax);
        const pdfL17b = pdfCents(pdf.text, SCHEDULE_2_2026_FIELDS.line17bAdditionalMedicareWageTax);
        expect(pdfL11).toBe(expectedSeMed);
        expect(pdfL17b).toBe(expectedWageMed);

        const report = secondOpinion(
          input,
          result,
          FiledPacketSchema.parse({
            taxYear: 2026,
            schedule2Layout: "ty2026",
            input,
            inputsConfirmed: true,
            lines: [
              { form: "Schedule 2", line: "11", amountCents: pdfL11 },
              { form: "Schedule 2", line: "17b", amountCents: pdfL17b },
            ],
          }),
          calculateReturn,
        );
        expect(report).toMatchObject({ compared: 2, differences: 0, unresolved: 0 });
        expect(report.warnings.some((w) => w.includes("schedule2Layout"))).toBe(false);
      },
    ),
    { numRuns: 25 },
  );
});

it("compares saved legacy 2026 packets accurately without inferring layout from line 11 alone", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 22_000_000, max: 30_000_000 }),
      fc.oneof(fc.constant(0), fc.integer({ min: 1_500_000, max: 5_000_000 })),
      fc.integer({ min: 1_000_000, max: 4_000_000 }),
      fc.integer({ min: 20_000, max: 150_000 }),
      fc.integer({ min: 1, max: 500 }),
      (wagesCents, seProfitCents, interestCents, uncollectedFicaCents, deltaCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Corp",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 4_000_000,
              box3SsWagesCents: Math.min(wagesCents, 18_450_000),
              box5MedicareWagesCents: wagesCents,
              box12: [{ code: "A", amountCents: uncollectedFicaCents }],
            },
          ],
          scheduleCNetProfitCents: seProfitCents,
          form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: interestCents }],
        });
        const result = calculateReturn(input);
        const f = result.federal;
        const legacyLines = comparablePacketLines(input, result, { schedule2Layout: "legacy" }).filter((row) => row.form === "Schedule 2");
        const legacyMap = new Map(legacyLines.map((row) => [row.line, row.amountCents]));
        expect(legacyMap.get("11")).toBe(f.additionalMedicareTaxCents);
        expect(legacyMap.get("12")).toBe(f.niitCents);
        expect(legacyMap.get("13")).toBe(uncollectedFicaCents);
        expect(legacyMap.has("6")).toBe(false);
        expect(legacyMap.has("17b")).toBe(false);
        expect(legacyMap.has("17c")).toBe(false);

        const savedLines = [
          { form: "Schedule 2", line: "11", amountCents: f.additionalMedicareTaxCents },
          { form: "Schedule 2", line: "12", amountCents: f.niitCents },
          { form: "Schedule 2", line: "13", amountCents: uncollectedFicaCents },
        ];
        const legacyReport = secondOpinion(
          input,
          result,
          FiledPacketSchema.parse({ taxYear: 2026, schedule2Layout: "legacy", input, inputsConfirmed: true, lines: savedLines }),
          calculateReturn,
        );
        expect(legacyReport).toMatchObject({ compared: 3, differences: 0, unresolved: 0 });
        expect(legacyReport.warnings.some((w) => w.includes("schedule2Layout"))).toBe(false);

        const driftedReport = secondOpinion(
          input,
          result,
          FiledPacketSchema.parse({
            taxYear: 2026,
            schedule2Layout: "legacy",
            input,
            inputsConfirmed: true,
            lines: [
              { form: "Schedule 2", line: "11", amountCents: f.additionalMedicareTaxCents },
              { form: "Schedule 2", line: "12", amountCents: f.niitCents + deltaCents },
              { form: "Schedule 2", line: "13", amountCents: uncollectedFicaCents },
            ],
          }),
          calculateReturn,
        );
        expect(driftedReport).toMatchObject({ compared: 3, differences: 1 });
        expect(driftedReport.rows.find((row) => row.line === "12")).toMatchObject({
          status: "computation_disagreement",
          deltaCents: -deltaCents,
        });

        const unversioned = secondOpinion(
          input,
          result,
          FiledPacketSchema.parse({ taxYear: 2026, input, inputsConfirmed: true, lines: savedLines }),
          calculateReturn,
        );
        expect(unversioned.warnings.some((w) => w.includes("schedule2Layout"))).toBe(true);
        expect(unversioned.compared).toBe(1);
        expect(unversioned.rows.find((row) => row.line === "11")?.deltaCents).toBe(
          (f.additionalMedicareSeTaxCents ?? 0) - f.additionalMedicareTaxCents,
        );

        const mixedLegacy = secondOpinion(
          input,
          result,
          FiledPacketSchema.parse({
            taxYear: 2026,
            schedule2Layout: "legacy",
            input,
            inputsConfirmed: true,
            lines: [...savedLines, { form: "Schedule 2", line: "17b", amountCents: f.additionalMedicareWageAndRrtaTaxCents ?? 0 }],
          }),
          calculateReturn,
        );
        expect(mixedLegacy.compared).toBe(3);
        expect(mixedLegacy.rows[3]).toMatchObject({ status: "not_compared", line: null });
      },
    ),
    { numRuns: 20 },
  );
});
