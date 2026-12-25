import assert from "node:assert/strict";
import { mapNyIt203Fields, NY_IT203_FIELDS, NY_IT203_LOCAL_FIELDS } from "../../src/export/states/ny-field-maps.js";
import { TAX_YEARS, type RoundingMode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { bigLine, bigRational } from "./state-oracle-math.js";

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

const MCTMT_ZONE1_ORACLE: Record<TaxYear, bigint> = {
  2022: 3_400n,
  2023: 4_700n,
  2024: 6_000n,
  2025: 6_000n,
  2026: 6_000n,
};

function hasStateWarning(warnings: readonly { code: string }[], code: string): boolean {
  return warnings.some((w) => w.code === code);
}

function wholeStr(cents: number): string {
  return String(Math.round(cents / 100));
}

export function verifyNyMctmtOracle(): number {
  let checks = 0;

  for (const taxYear of TAX_YEARS) {
    const thresholdCents = taxYear >= 2026 ? 15_000_000 : 5_000_000;
    const zone1Rate = MCTMT_ZONE1_ORACLE[taxYear];
    const zone2Rate = 3_400n;
    const profits = [
      4_000_049,
      taxYear >= 2026 ? 16_242_500 : 5_414_100,
      taxYear >= 2026 ? 18_500_051 : 8_500_051,
      25_000_049,
    ];

    for (const mode of MODES) {
      for (const profitCents of profits) {
        const baseDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "NY",
          roundingMode: mode,
          scheduleCNetProfitCents: profitCents,
        };
        const netSeCents = bigRational(bigLine(profitCents, mode), 9_235n, 10_000n, mode);
        const above = netSeCents > thresholdCents;
        const noneRes = calculateReturn({ ...baseDraft, mctmtZone: "none" });
        const omittedRes = calculateReturn(baseDraft);
        const z1Res = calculateReturn({ ...baseDraft, mctmtZone: "zone1" });
        const z2Res = calculateReturn({ ...baseDraft, mctmtZone: "zone2" });

        assert.equal(noneRes.state.lines.find((l) => l.line === "54b"), undefined, `NY MCTMT none line 54b ${taxYear}/${mode}/${profitCents}`);
        assert.equal(hasStateWarning(noneRes.state.warnings, "NY_MCTMT_ZONE_REVIEW"), false, `NY MCTMT none warning ${taxYear}/${mode}/${profitCents}`);
        assert.equal(hasStateWarning(omittedRes.state.warnings, "NY_MCTMT_ZONE_REVIEW"), above, `NY MCTMT omitted warning ${taxYear}/${mode}/${profitCents}`);
        assert.equal(omittedRes.state.totalTaxCents, noneRes.state.totalTaxCents, `NY MCTMT omitted tax ${taxYear}/${mode}/${profitCents}`);

        const expectedZ1 = above ? bigRational(netSeCents, zone1Rate, 1_000_000n, mode) : 0;
        const expectedZ2 = above ? bigRational(netSeCents, zone2Rate, 1_000_000n, mode) : 0;
        assert.equal(z1Res.state.lines.find((l) => l.line === "54b")?.amountCents ?? 0, expectedZ1, `NY MCTMT zone1 line 54b ${taxYear}/${mode}/${profitCents}`);
        assert.equal(z2Res.state.lines.find((l) => l.line === "54b")?.amountCents ?? 0, expectedZ2, `NY MCTMT zone2 line 54b ${taxYear}/${mode}/${profitCents}`);
        assert.equal(z1Res.state.totalTaxCents, noneRes.state.totalTaxCents + expectedZ1, `NY MCTMT zone1 total ${taxYear}/${mode}/${profitCents}`);
        assert.equal(z2Res.state.totalTaxCents, noneRes.state.totalTaxCents + expectedZ2, `NY MCTMT zone2 total ${taxYear}/${mode}/${profitCents}`);
        assert.equal(hasStateWarning(z1Res.state.warnings, "NY_MCTMT_ZONE_REVIEW"), false);
        assert.equal(hasStateWarning(z2Res.state.warnings, "NY_MCTMT_ZONE_REVIEW"), false);
        checks += 4;
      }

      const primaryProfit = taxYear >= 2026 ? 20_000_000 : 10_000_000;
      const spouseProfit = 3_000_000;
      const jointBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "mfj",
        state: "NY",
        roundingMode: mode,
        form1099Necs: [
          { id: "n1", owner: "primary", payer: "P1", box1NonemployeeCompensationCents: primaryProfit },
          { id: "n2", owner: "spouse", payer: "P2", box1NonemployeeCompensationCents: spouseProfit },
        ],
      };
      const jointNone = calculateReturn({ ...jointBase, mctmtZone: "none" });
      const jointZ1 = calculateReturn({ ...jointBase, mctmtZone: "zone1" });
      const jointZ2 = calculateReturn({ ...jointBase, mctmtZone: "zone2" });
      const primaryNetSe = bigRational(bigLine(primaryProfit, mode), 9_235n, 10_000n, mode);
      const expectedJointZ1 = bigRational(primaryNetSe, zone1Rate, 1_000_000n, mode);
      const expectedJointZ2 = bigRational(primaryNetSe, zone2Rate, 1_000_000n, mode);
      assert.equal(jointZ1.state.lines.find((l) => l.line === "54a")?.amountCents, primaryNetSe, `NY MCTMT joint per-spouse base ${taxYear}/${mode}`);
      assert.equal(jointZ1.state.lines.find((l) => l.line === "54b")?.amountCents, expectedJointZ1, `NY MCTMT joint zone1 ${taxYear}/${mode}`);
      assert.equal(jointZ2.state.lines.find((l) => l.line === "54b")?.amountCents, expectedJointZ2, `NY MCTMT joint zone2 ${taxYear}/${mode}`);
      assert.equal(jointZ1.state.totalTaxCents, jointNone.state.totalTaxCents + expectedJointZ1, `NY MCTMT joint zone1 total ${taxYear}/${mode}`);
      assert.equal(jointZ2.state.totalTaxCents, jointNone.state.totalTaxCents + expectedJointZ2, `NY MCTMT joint zone2 total ${taxYear}/${mode}`);
      checks += 2;

      const pyProfit = taxYear >= 2026 ? 35_000_049 : 20_000_049;
      const pyFedNetSe = bigRational(bigLine(pyProfit, mode), 9_235n, 10_000n, mode);
      for (const ratioBps of [2_000, 5_000, 12_500] as const) {
        const cappedBps = ratioBps > 10_000 ? 10_000 : ratioBps;
        const allocatedNetSe = cappedBps === 10_000 ? pyFedNetSe : bigRational(pyFedNetSe, BigInt(cappedBps), 10_000n, mode);
        const pyAbove = allocatedNetSe > thresholdCents;
        const expectedPyZ1 = pyAbove ? bigRational(allocatedNetSe, zone1Rate, 1_000_000n, mode) : 0;
        const expectedPyZ2 = pyAbove ? bigRational(allocatedNetSe, zone2Rate, 1_000_000n, mode) : 0;

        const pyOmitted = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "NY",
          roundingMode: mode,
          scheduleCNetProfitCents: pyProfit,
          partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: ratioBps / 10_000 }],
        });
        const pyOmittedRow = pyOmitted.stateReturns?.find((row) => row.code === "NY");
        assert.ok(pyOmittedRow, `Expected NY IT-203 omitted row ${taxYear}/${mode}/${ratioBps}`);
        assert.equal(hasStateWarning(pyOmittedRow.warnings, "NY_MCTMT_ZONE_REVIEW"), pyAbove, `IT-203 omitted warning ${taxYear}/${mode}/${ratioBps}`);
        assert.equal(
          hasStateWarning(pyOmittedRow.warnings, "NY_MCTMT_ALLOCATION_ESTIMATE"),
          ratioBps < 10_000 && pyFedNetSe > thresholdCents,
          `IT-203 allocation estimate warning ${taxYear}/${mode}/${ratioBps}`,
        );
        if (pyAbove) {
          const zoneWarn = pyOmittedRow.warnings.find((w) => w.code === "NY_MCTMT_ZONE_REVIEW");
          assert.ok(zoneWarn?.message.includes("Form IT-203 (lines 52b-52f)"), `IT-203 zone warning form ref ${taxYear}/${mode}/${ratioBps}`);
        }

        const pyNycDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "NY",
          roundingMode: mode,
          scheduleCNetProfitCents: pyProfit,
          partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: ratioBps / 10_000 }],
          nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6 },
        };
        const pyNycRes = calculateReturn(pyNycDraft);
        const pyNycRow = pyNycRes.stateReturns?.find((row) => row.code === "NY");
        assert.ok(pyNycRow, `Expected NY IT-203 NYC row ${taxYear}/${mode}/${ratioBps}`);
        assert.equal(pyNycRow.formName, "Form IT-203");
        const nyc3601 = pyNycRow.lines.find((l) => l.line === "360.1-nyc")?.amountCents ?? 0;
        const total3601 = pyNycRow.lines.find((l) => l.line === "360.1-total")?.amountCents ?? 0;
        assert.equal(total3601, nyc3601, `IT-203 360.1-total excludes MCTMT ${taxYear}/${mode}/${ratioBps}`);
        assert.equal(pyNycRow.lines.find((l) => l.line === "54b")?.amountCents ?? 0, expectedPyZ1, `IT-203 Z1 54b ${taxYear}/${mode}/${ratioBps}`);
        assert.equal(pyNycRow.lines.find((l) => l.line === "54a")?.amountCents ?? 0, expectedPyZ1 > 0 ? allocatedNetSe : 0, `IT-203 Z1 54a ${taxYear}/${mode}/${ratioBps}`);
        assert.equal(pyNycRow.localTaxCents, total3601 + expectedPyZ1, `IT-203 Z1 localTaxCents ${taxYear}/${mode}/${ratioBps}`);

        const mapped = mapNyIt203Fields(pyNycDraft, pyNycRow, pyNycRes, { state: "NY", residency: "part_year", apportionmentRatio: ratioBps / 10_000 });
        if (expectedPyZ1 > 0) {
          assert.equal(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone1Base], wholeStr(allocatedNetSe));
          assert.equal(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone1Tax], wholeStr(expectedPyZ1));
          assert.equal(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtTotal], wholeStr(expectedPyZ1));
          assert.equal(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone2Base], undefined);
        } else {
          assert.equal(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone1Base], undefined);
          assert.equal(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtTotal], undefined);
        }
        assert.equal(mapped.text[NY_IT203_LOCAL_FIELDS.totalLocalTaxes], wholeStr(pyNycRow.localTaxCents ?? 0));
        assert.equal(mapped.text[NY_IT203_FIELDS.totalTax], wholeStr(pyNycRow.totalTaxCents));

        const nrZ2Draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "NY",
          roundingMode: mode,
          scheduleCNetProfitCents: pyProfit,
          partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: ratioBps / 10_000 }],
          nyLocalResidency: { mctmtZone: "zone2" },
        };
        const nrZ2Res = calculateReturn(nrZ2Draft);
        const nrZ2Row = nrZ2Res.stateReturns?.find((row) => row.code === "NY");
        assert.ok(nrZ2Row, `Expected NY IT-203 nonresident Z2 row ${taxYear}/${mode}/${ratioBps}`);
        assert.equal(nrZ2Row.lines.find((l) => l.line === "360.1-total"), undefined);
        assert.equal(nrZ2Row.lines.find((l) => l.line === "54b")?.amountCents ?? 0, expectedPyZ2, `IT-203 NR Z2 54b ${taxYear}/${mode}/${ratioBps}`);
        assert.equal(nrZ2Row.localTaxCents, expectedPyZ2);
        const nrMapped = mapNyIt203Fields(nrZ2Draft, nrZ2Row, nrZ2Res, { state: "NY", residency: "nonresident", apportionmentRatio: ratioBps / 10_000 });
        if (expectedPyZ2 > 0) {
          assert.equal(nrMapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone2Base], wholeStr(allocatedNetSe));
          assert.equal(nrMapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone2Tax], wholeStr(expectedPyZ2));
          assert.equal(nrMapped.text[NY_IT203_LOCAL_FIELDS.mctmtTotal], wholeStr(expectedPyZ2));
          assert.equal(nrMapped.text[NY_IT203_LOCAL_FIELDS.totalLocalTaxes], wholeStr(expectedPyZ2));
        }
        checks += 3;
      }

      const crossZoneRes = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "NY",
        roundingMode: mode,
        scheduleCNetProfitCents: pyProfit,
        nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3, mctmtZone: "zone2" },
      });
      const expectedCrossZ2 = pyFedNetSe > thresholdCents ? bigRational(pyFedNetSe, zone2Rate, 1_000_000n, mode) : 0;
      assert.equal(crossZoneRes.state.lines.find((l) => l.line === "54a")?.amountCents ?? 0, expectedCrossZ2 > 0 ? pyFedNetSe : 0, `NY full-year PY-NYC explicit Z2 base ${taxYear}/${mode}`);
      assert.equal(crossZoneRes.state.lines.find((l) => l.line === "54b")?.amountCents ?? 0, expectedCrossZ2, `NY full-year PY-NYC explicit Z2 tax ${taxYear}/${mode}`);
      checks++;
    }
  }
  return checks;
}
