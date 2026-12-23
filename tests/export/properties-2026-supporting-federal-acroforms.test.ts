import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { mapScheduleCFields } from "../../src/export/federal/f1040sc-fields.js";
import { mapScheduleEFields } from "../../src/export/federal/f1040se-fields.js";
import { mapScheduleFFields } from "../../src/export/federal/f1040sf-fields.js";
import { mapScheduleSeFields } from "../../src/export/federal/f1040sse-fields.js";
import { mapForm1116Fields } from "../../src/export/federal/f1116-fields.js";
import { mapForm4684Fields } from "../../src/export/federal/f4684-fields.js";
import { mapForm4952Fields } from "../../src/export/federal/f4952-fields.js";
import { mapForm5695Fields } from "../../src/export/federal/f5695-fields.js";
import { mapForm6781Fields } from "../../src/export/federal/f6781-fields.js";
import { mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import { mapForm8606Fields } from "../../src/export/federal/f8606-fields.js";
import { mapForm8815Fields } from "../../src/export/federal/f8815-fields.js";
import { mapForm8824Fields } from "../../src/export/federal/f8824-fields.js";
import { mapForm8863Fields } from "../../src/export/federal/f8863-fields.js";
import { mapForm8962Fields } from "../../src/export/federal/f8962-fields.js";
import type { SupportingFormFields, SupportingFormMapper } from "../../src/export/federal/supporting-kit.js";
import { applyFieldValuesToDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORM_KEYS = [
  "f1040sc",
  "f1040se",
  "f1040sf",
  "f1040sse",
  "f1116",
  "f4684",
  "f4952",
  "f5695",
  "f6781",
  "f8582",
  "f8606",
  "f8815",
  "f8824",
  "f8863",
  "f8962",
] as const;

const DIR_2025 = join(process.cwd(), "assets", "forms", "2025");
const DIR_2026 = join(process.cwd(), "assets", "forms", "2026");
const HAS_PDFS = FORM_KEYS.every((k) => existsSync(join(DIR_2025, `${k}.pdf`)) && existsSync(join(DIR_2026, `${k}.pdf`)));
const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;
const p3 = (path: string) => `topmostSubform[0].Page3[0].${path}`;

type LineAnchor = { field: string; page: number; printedTokens: readonly string[] };
const a = (field: string, page: number, ...printedTokens: string[]): LineAnchor => ({ field, page, printedTokens });
const w2 = (box1WagesCents: number, box2FedWithheldCents: number, extra: Record<string, unknown> = {}) => ({
  id: "w2-1",
  employer: "Acme Corp",
  owner: "primary" as const,
  box1WagesCents,
  box2FedWithheldCents,
  ...extra,
});

async function extractPdfTextItems(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true, verbosity: 0 });
  const doc = await task.promise;
  const items: Array<{ page: number; x: number; y: number; str: string }> = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const content = await (await doc.getPage(p)).getTextContent();
    for (const item of content.items) {
      if (!("str" in item)) continue;
      const str = item.str.trim();
      if (!str) continue;
      const [, , , , x, y] = item.transform;
      items.push({ page: p - 1, x, y, str });
    }
  }
  await task.destroy();
  return items;
}

function extractWidgetPositions(doc: PDFDocument) {
  const pages = doc.getPages();
  const pageIndexByRef = new Map<string, number>(pages.map((p, idx) => [p.ref.toString(), idx]));
  const positions = new Map<string, { page: number; cy: number }>();
  for (const field of doc.getForm().getFields()) {
    const widget = field.acroField.getWidgets()[0];
    if (!widget) continue;
    const rect = widget.getRectangle();
    const pageRef = widget.P();
    positions.set(field.getName(), { page: pageRef ? (pageIndexByRef.get(pageRef.toString()) ?? -1) : -1, cy: rect.y + rect.height / 2 });
  }
  return positions;
}

async function fillVerifyAndAnchor(
  year: 2025 | 2026,
  formKey: (typeof FORM_KEYS)[number],
  values: SupportingFormFields,
  anchors: readonly LineAnchor[] = [],
): Promise<void> {
  const dir = year === 2026 ? DIR_2026 : DIR_2025;
  const bytes = new Uint8Array(await readFile(join(dir, `${formKey}.pdf`)));
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  doc.catalog.getAcroForm()?.dict.delete(PDFName.of("XFA"));

  const applied = applyFieldValuesToDocument(doc, `${formKey}-${year}`, values, { strict: true });
  expect(applied.diagnostics, `${formKey} ${year} fill diagnostics`).toEqual([]);
  const saved = await doc.save();

  const reloaded = await PDFDocument.load(saved, { ignoreEncryption: true });
  const readback = readFormFieldValues(reloaded);
  for (const [name, expected] of Object.entries(values.text)) {
    expect(readback.text[name], `${formKey} ${year} text ${name}`).toBe(expected);
  }
  for (const [name, expected] of Object.entries(values.checkboxes)) {
    expect(readback.checkboxes[name] ?? false, `${formKey} ${year} checkbox ${name}`).toBe(expected);
  }

  if (anchors.length > 0) {
    const positions = extractWidgetPositions(doc);
    const textItems = await extractPdfTextItems(bytes);
    for (const anchor of anchors) {
      const mapped = Object.hasOwn(values.text, anchor.field) || Object.hasOwn(values.checkboxes, anchor.field);
      expect(mapped, `${formKey} ${year} expected mapped field ${anchor.field}`).toBe(true);
      const pos = positions.get(anchor.field);
      expect(pos?.page, `${formKey} ${year} page for ${anchor.field}`).toBe(anchor.page);
      if (!pos) continue;
      const rowText = textItems
        .filter((t) => t.page === anchor.page && Math.abs(t.y - pos.cy) <= 10)
        .sort((x1, x2) => x1.x - x2.x)
        .map((t) => t.str)
        .join(" ");
      for (const token of anchor.printedTokens) {
        expect(rowText, `${formKey} ${year} field ${anchor.field} near "${token}"`).toContain(token);
      }
    }
  }
}

function runMapper(mapper: SupportingFormMapper, draft: TaxReturnInputDraft): SupportingFormFields {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const mapped = mapper(input, result);
  expect(mapped.divergence).toBeUndefined();
  expect(Object.keys(mapped.text).length + Object.keys(mapped.checkboxes).length).toBeGreaterThan(0);
  return mapped;
}

const baseDraft = (taxYear: 2025 | 2026): TaxReturnInputDraft => ({
  taxYear,
  filingStatus: "single",
  roundingMode: "wholeDollar",
  state: "none",
});

interface FormCase {
  key: (typeof FORM_KEYS)[number];
  mapper: SupportingFormMapper;
  draft: (year: 2025 | 2026) => TaxReturnInputDraft;
  anchors2026: readonly LineAnchor[];
  expected2025Fields: readonly string[];
}

const FORM_CASES: readonly FormCase[] = [
  {
    key: "f1040sc",
    mapper: mapScheduleCFields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      scheduleCBusinesses: [
        {
          owner: "primary",
          principalBusiness: "Software Consulting",
          businessCode: "541511",
          businessName: "Acme Dev LLC",
          ein: "12-3456789",
          businessAddress: "100 Main St",
          businessCityStateZip: "Austin, TX 78701",
          accountingMethod: "cash",
          materialParticipation: true,
          grossReceiptsCents: 120_000_00,
          advertisingCents: 1_200_00,
          interestMortgageCents: 800_00,
          interestOtherCents: 450_00,
          officeExpenseCents: 900_00,
          otherExpenses: [{ description: "Cloud hosting", amountCents: 600_00 }],
        },
      ],
    }),
    anchors2026: [
      a(p1("f1_13[0]"), 0, "1", "Gross receipts"),
      a(p1("f1_19[0]"), 0, "7", "Gross income"),
      a(p1("Lines8-16c_ReadOrder[0].f1_20[0]"), 0, "8", "Advertising"),
      a(p1("Lines8-16c_ReadOrder[0].f1_28[0]"), 0, "16a"),
      a(p1("Lines8-16c_ReadOrder[0].f1_31[0]"), 0, "16c", "Other"),
      a(p1("f1_33[0]"), 0, "18", "Office expense"),
      a(p1("f1_45[0]"), 0, "27b", "Other expenses"),
      a(p1("f1_46[0]"), 0, "28", "Total expenses"),
      a(p1("f1_47[0]"), 0, "29", "Tentative profit"),
      a(p1("f1_51[0]"), 0, "31"),
      a(p2("f2_33[0]"), 1, "48", "Total other expenses"),
    ],
    expected2025Fields: [p1("f1_10[0]"), p1("Lines8-17[0].f1_26[0]"), p1("f1_46[0]"), p2("PartVTable[0].Item1[0].f2_15[0]")],
  },
  {
    key: "f1040se",
    mapper: mapScheduleEFields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(80_000_00, 10_000_00)],
      scheduleEProperties: [
        {
          address: "42 Oak Ave",
          propertyType: "1",
          fairRentalDays: 365,
          personalUseDays: 0,
          rentsReceivedCents: 24_000_00,
          mortgageInterestCents: 6_000_00,
          otherInterestCents: 500_00,
          repairsCents: 1_500_00,
          taxesCents: 2_000_00,
          depreciationCents: 3_000_00,
          otherExpensesCents: 400_00,
          otherExpenseDescription: "HOA dues",
          activeRentalParticipation: true,
        },
      ],
      k1s: [{ entityName: "Oak Partners LP", entityType: "P", ein: "98-7654321", nonpassiveIncomeCents: 5_000_00 }],
    }),
    anchors2026: [
      a(p1("Table_Income[0].Line3[0].f1_28[0]"), 0, "3", "Rents received"),
      a(p1("Table_Expenses[0].Line12[0].f1_55[0]"), 0, "12", "Mortgage interest"),
      a(p1("Table_Expenses[0].Line13b[0].f1_64[0]"), 0, "13b", "Other"),
      a(p1("Table_Expenses[0].Line19[0].f1_83[0]"), 0, "19", "Other"),
      a(p1("Table_Expenses[0].Line20[0].f1_86[0]"), 0, "20", "Total expenses"),
      a(p1("f1_95[0]"), 0, "23a"),
      a(p1("f1_99[0]"), 0, "23e"),
      a(p2("f2_3[0]"), 1, "24", "Income"),
      a(p2("f2_5[0]"), 1, "26"),
      a(p2("f2_48[0]"), 1, "30"),
      a(p2("f2_50[0]"), 1, "32"),
      a(p3("f3_4[0]"), 2, "41", "Total income"),
    ],
    expected2025Fields: [p1("Table_Line1a[0].RowA[0].f1_3[0]"), p1("Table_Expenses[0].Line13[0].f1_46[0]"), p1("f1_84[0]"), p2("f2_78[0]")],
  },
  {
    key: "f1040sf",
    mapper: mapScheduleFFields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      scheduleF: {
        principalCropOrActivity: "Corn",
        activityCode: "111150",
        accountingMethod: "cash",
        raisedProductsSalesCents: 80_000_00,
        conservationExpensesCents: 2_000_00,
        otherFarmExpensesCents: 18_000_00,
      },
    }),
    anchors2026: [
      a(p1("f1_9[0]"), 0, "2", "Sales of livestock"),
      a(p1("f1_22[0]"), 0, "9", "Gross income"),
      a(p1("Lines10-22[0].f1_25[0]"), 0, "12", "Conservation"),
      a(p1("f1_48[0]"), 0, "32a"),
      a(p1("f1_49[0]"), 0, "32a"),
      a(p1("f1_60[0]"), 0, "33", "Total expenses"),
      a(p1("f1_61[0]"), 0, "34", "Net farm profit"),
    ],
    expected2025Fields: [p1("f1_47[0]"), p1("f1_48[0]"), p1("f1_59[0]"), p1("f1_60[0]")],
  },
  {
    key: "f1040sse",
    mapper: mapScheduleSeFields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(50_000_00, 6_000_00, { box3SsWagesCents: 50_000_00 })],
      form1099Necs: [{ id: "nec-1", payer: "Client LLC", owner: "primary", box1NonemployeeCompensationCents: 40_000_00 }],
    }),
    anchors2026: [
      a(p1("f1_5[0]"), 0, "2", "Net profit"),
      a(p1("f1_7[0]"), 0, "4a"),
      a(p1("f1_14[0]"), 0, "8a"),
      a(p1("f1_18[0]"), 0, "9", "Subtract line 8d"),
      a(p1("f1_21[0]"), 0, "12", "Self-employment tax"),
      a(p1("f1_22[0]"), 0, "13"),
    ],
    expected2025Fields: [p1("Line8a_ReadOrder[0].f1_14[0]"), p1("f1_21[0]")],
  },
  {
    key: "f1116",
    mapper: mapForm1116Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(90_000_00, 15_000_00)],
      form1099Divs: [
        {
          id: "div-1",
          payer: "Global ETF",
          owner: "primary",
          box1aOrdinaryDividendsCents: 10_000_00,
          box1bQualifiedDividendsCents: 5_000_00,
          box7ForeignTaxPaidCents: 600_00,
        },
      ],
      foreignPassiveIncomeCents: 10_000_00,
    }),
    anchors2026: [
      a(p1("Table_Part1_LinesI-1a[0].Line1a[0].ColA[0].f1_08[0]"), 0, "1a"),
      a(p1("f1_11[0]"), 0, "1a"),
      a(p1("Table_Part1_Lines2-6[0].Line3a[0].f1_15[0]"), 0, "3a"),
      a(p1("f1_49[0]"), 0, "7", "Subtract line 6"),
      a(p2("Credit_ReadOrder[0].c2_1[0]"), 1, "Paid"),
      a(p2("f2_43[0]"), 1, "8", "Add lines A through C"),
      a(p2("Line9_ReadOrder[0].f2_44[0]"), 1, "9"),
      a(p2("f2_56[0]"), 1, "21", "Multiply line 20"),
      a(p2("f2_59[0]"), 1, "24"),
      a(p2("f2_70[0]"), 1, "35", "foreign tax credit"),
    ],
    expected2025Fields: [p1("Table_Part1_LinesI-1a[0].Line1a[0].ColA[0].f1_10[0]"), p1("f1_82[0]"), p2("f2_27[0]")],
  },
  {
    key: "f4684",
    mapper: mapForm4684Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(100_000_00, 18_000_00)],
      form4684: {
        sectionAEvents: [
          {
            description: "Hurricane",
            federallyDeclaredDisaster: true,
            femaDisasterCode: "DR-4800",
            properties: [
              {
                description: "Primary home",
                basisCents: 300_000_00,
                insuranceReimbursementCents: 20_000_00,
                fmvBeforeCents: 350_000_00,
                fmvAfterCents: 280_000_00,
              },
            ],
          },
        ],
        sectionBEvents: [
          {
            description: "Rental roof",
            propertyCategory: "business",
            holdingPeriod: "long",
            costOrAdjustedBasisCents: 25_000_00,
            insuranceOrReimbursementCents: 5_000_00,
            fmvBeforeCents: 30_000_00,
            fmvAfterCents: 15_000_00,
          },
        ],
      },
    }),
    anchors2026: [
      a(p1("f1_03[0]"), 0, "DR-"),
      a(p1("Table_Line1[0].RowA[0].f1_05[0]"), 0, "Property", "A"),
      a(p1("f1_53[0]"), 0, "10", "Casualty or theft loss"),
      a(p1("f1_57[0]"), 0, "14"),
      a(p2("f2_03[0]"), 1, "Property", "A"),
      a(p2("Table_Lines20-27[0].Line20[0].f2_07[0]"), 1, "20"),
      a(p2("f2_39[0]"), 1, "28"),
      a(p2("Table_Line34[0].Row1[0].Col_Bi[0].f2_55[0]"), 1, "34"),
    ],
    expected2025Fields: [p1("f1_3[0]"), p2("Table_Line20-27[0].Line20[0].f2_7[0]"), p2("Table_Line34[0].Row1[0].bi[0].f2_55[0]")],
  },
  {
    key: "f4952",
    mapper: mapForm4952Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(120_000_00, 20_000_00)],
      form1099Ints: [{ id: "int-1", payer: "Bank", owner: "primary", box1InterestCents: 4_000_00 }],
      investmentInterestExpenseCents: 6_000_00,
      priorYearInvestmentInterestCarryforwardCents: 1_000_00,
      itemizedDeductions: { mortgageInterestCents: 18_000_00, stateAndLocalTaxesPaidCents: 10_000_00 },
    }),
    anchors2026: [
      a(p1("f1_3[0]"), 0, "1", "Investment interest expense"),
      a(p1("f1_5[0]"), 0, "3", "Total investment interest"),
      a(p1("Line4a_ReadOrder[0].f1_6[0]"), 0, "4a"),
      a(p1("f1_15[0]"), 0, "6", "Net investment income"),
      a(p1("f1_17[0]"), 0, "8", "Investment interest expense deduction"),
    ],
    expected2025Fields: [p1("f1_03[0]"), p1("Line4a_ReadOrder[0].f1_06[0]"), p1("f1_17[0]")],
  },
  {
    key: "f5695",
    mapper: mapForm5695Fields,
    draft: (taxYear) => ({ ...baseDraft(taxYear), w2s: [w2(40_000_00, 3_000_00)], form5695: { priorYearCarryforwardCents: 5_000_00 } }),
    anchors2026: [
      a(p1("f1_3[0]"), 0, "1", "Credit carryforward from 2025"),
      a(p1("f1_4[0]"), 0, "2", "Limitation based on tax liability"),
      a(p1("f1_5[0]"), 0, "3", "Residential clean energy credit"),
      a(p1("f1_6[0]"), 0, "4", "Credit carryforward to 2027"),
    ],
    expected2025Fields: [p1("f1_26[0]"), p1("f1_28[0]"), p1("f1_29[0]"), p1("f1_30[0]")],
  },
  {
    key: "f6781",
    mapper: mapForm6781Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(90_000_00, 14_000_00)],
      form6781: { contracts: [{ description: "ES Futures", gainCents: 10_000_00, lossCents: 2_000_00 }] },
    }),
    anchors2026: [
      a(p1("Table_Line1[0].Row1[0].f1_3[0]"), 0, "1"),
      a(p1("Table_Line1[0].Row1[0].f1_4[0]"), 0, "1"),
      a(p1("Table_Line1[0].Row1[0].f1_5[0]"), 0, "1"),
      a(p1("f1_14[0]"), 0, "3", "Net gain"),
      a(p1("f1_19[0]"), 0, "8"),
      a(p1("f1_20[0]"), 0, "9"),
    ],
    expected2025Fields: [p1("Table_Line1[0].Row1[0].f1_03[0]"), p1("Table_Line1[0].Row1[0].f1_05[0]")],
  },
  {
    key: "f8582",
    mapper: mapForm8582Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(130_000_00, 24_000_00)],
      passiveActivities: [
        { name: "Maple Rental", activityKind: "rental", currentIncomeOrLossCents: -20_000_00, activeRentalParticipation: true },
        { name: "LP Passive", activityKind: "k1_partnership", currentIncomeOrLossCents: -5_000_00, activeRentalParticipation: false },
      ],
    }),
    anchors2026: [
      a(p1("f1_4[0]"), 0, "1b"),
      a(p1("f1_6[0]"), 0, "1d"),
      a(p1("f1_8[0]"), 0, "2b"),
      a(p1("f1_17[0]"), 0, "9"),
      a(p1("f1_19[0]"), 0, "11", "Total losses allowed"),
      a(p1("Table_PartIV[0].Row6[0].f1_51[0]"), 0, "Total"),
      a(p2("Table_PartV[0].Total[0].f2_32[0]"), 1, "Total"),
    ],
    expected2025Fields: [p1("f1_04[0]"), p1("Table_Part4[0].Row6[0].f1_51[0]"), p2("Table_Part5[0].Row1[0].f2_01[0]")],
  },
  {
    key: "f8606",
    mapper: mapForm8606Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(180_000_00, 35_000_00)],
      form8606: {
        nondeductibleBasisCents: 7_000_00,
        priorBasisCents: 3_000_00,
        yearEndTraditionalIraValueCents: 10_000_00,
        traditionalIraDistributionsCents: 0,
        rothConversionCents: 10_000_00,
      },
    }),
    anchors2026: [
      a(p1("f1_11[0]"), 0, "1", "nondeductible contributions"),
      a(p1("f1_13[0]"), 0, "3", "Add lines 1 and 2"),
      a(p1("f1_18[0]"), 0, "8", "converted"),
      a(p1("f1_25[0]"), 0, "14", "Subtract line 13"),
      a(p2("f2_4[0]"), 1, "16"),
      a(p2("f2_6[0]"), 1, "18", "Taxable amount"),
    ],
    expected2025Fields: [p1("f1_09[0]"), p1("f1_23[0]"), p2("f2_04[0]"), p2("f2_06[0]")],
  },
  {
    key: "f8815",
    mapper: mapForm8815Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(60_000_00, 8_000_00)],
      form1099Ints: [
        { id: "int-1", payer: "TreasuryDirect", owner: "primary", box1InterestCents: 2_000_00, box3UsSavingsBondInterestCents: 2_000_00 },
      ],
      form8815: { qualifiedHigherEducationExpensesCents: 8_000_00, totalProceedsCents: 10_000_00, interestRedeemedCents: 2_000_00 },
    }),
    anchors2026: [
      a(p1("f1_9[0]"), 0, "2", "qualified higher education"),
      a(p1("f1_11[0]"), 0, "4", "Subtract line 3"),
      a(p1("f1_12[0]"), 0, "5", "total proceeds"),
      a(p1("f1_16[0]"), 0, "8", "Multiply line 6"),
      a(p1("f1_23[0]"), 0, "14", "Excludable savings bond interest"),
    ],
    expected2025Fields: [p1("f1_12[0]"), p1("f1_19[0]"), p1("f1_26[0]")],
  },
  {
    key: "f8824",
    mapper: mapForm8824Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(80_000_00, 12_000_00)],
      form8824: {
        isRealProperty: true,
        relinquishedBasisCents: 200_000_00,
        likeKindFmvReceivedCents: 350_000_00,
        cashBootReceivedCents: 25_000_00,
      },
    }),
    anchors2026: [
      a(p1("c1_1[1]"), 0, "7"),
      a(p2("f2_8[0]"), 1, "15", "Cash received"),
      a(p2("f2_15[0]"), 1, "19", "Realized gain"),
      a(p2("f2_16[0]"), 1, "20", "smaller of line 15"),
      a(p2("f2_19[0]"), 1, "23", "Recognized gain"),
      a(p2("f2_20[0]"), 1, "24", "Deferred gain"),
      a(p2("f2_21[0]"), 1, "25", "Basis of like-kind property"),
    ],
    expected2025Fields: [p2("f2_16[0]"), p2("f2_20[0]"), p2("f2_22[0]")],
  },
  {
    key: "f8863",
    mapper: mapForm8863Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(55_000_00, 6_000_00)],
      form8863: {
        students: [
          {
            id: "stu-1",
            creditType: "aotc",
            qualifiedExpensesCents: 4_000_00,
            meetsAotcEligibility: true,
            details: {
              name: "Alex Student",
              ssn: "123-45-6789",
              institution: "State University",
              address: "1 Campus Way",
              ein: "11-2233445",
              received1098T: true,
              prior1098TBox7: false,
              fourPriorYears: false,
              halfTime: true,
              completedFourYears: false,
              felony: false,
            },
          },
        ],
      },
    }),
    anchors2026: [
      a(p1("f1_5[0]"), 0, "1"),
      a(p1("f1_13[0]"), 0, "8", "Refundable American opportunity"),
      a(p1("f1_25[0]"), 0, "19", "Nonrefundable education credits"),
      a(p2("f2_5[0]"), 1, "tax return"),
      a(p2("f2_34[0]"), 1, "30"),
    ],
    expected2025Fields: [p2("f2-5[0]"), p2("f2_34[0]")],
  },
  {
    key: "f8962",
    mapper: mapForm8962Fields,
    draft: (taxYear) => ({
      ...baseDraft(taxYear),
      w2s: [w2(45_000_00, 5_000_00)],
      form8962: {
        familySize: 1,
        region: "contiguous",
        months: Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: 500_00, slcspCents: 480_00, aptcCents: 350_00 })),
      },
    }),
    anchors2026: [
      a(p1("f1_3[0]"), 0, "1", "Tax family size"),
      a(p1("Line4_ReadOrder[0].c1_2[2]"), 0, "4", "Federal poverty line"),
      a(p1("Part2_Table2[0].BodyRow1[0].f1_18[0]"), 0, "12", "January"),
      a(p1("f1_90[0]"), 0, "24", "Total PTC"),
      a(p1("f1_91[0]"), 0, "25", "Advance payment of PTC"),
      a(p1("f1_93[0]"), 0, "27", "Excess advance payment"),
    ],
    expected2025Fields: [p1("c1_2[2]"), p1("Part2Table2[0].BodyRow1[0].f1_19[0]"), p1("f1_91[0]"), p1("f1_96[0]")],
  },
];

describe.skipIf(!HAS_PDFS)("2026 supporting federal AcroForms printed-line verification and 2025 parity", () => {
  for (const formCase of FORM_CASES) {
    it(`${formCase.key}: fills 2026 PDF with verified printed-line anchors and preserves 2025 mapping`, async () => {
      const mapped2026 = runMapper(formCase.mapper, formCase.draft(2026));
      await fillVerifyAndAnchor(2026, formCase.key, mapped2026, formCase.anchors2026);

      if (formCase.key === "f8962") {
        expect(mapped2026.text[p1("f1_94[0]")]).toBeUndefined();
        expect(mapped2026.text[p1("f1_95[0]")]).toBeUndefined();
      }

      const mapped2025 = runMapper(formCase.mapper, formCase.draft(2025));
      await fillVerifyAndAnchor(2025, formCase.key, mapped2025);
      for (const expected2025 of formCase.expected2025Fields) {
        const present = Object.hasOwn(mapped2025.text, expected2025) || Object.hasOwn(mapped2025.checkboxes, expected2025);
        expect(present, `${formCase.key} 2025 missing expected field ${expected2025}`).toBe(true);
      }
    });
  }
});
