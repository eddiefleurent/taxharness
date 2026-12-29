import { type OfficialIrsTemplates, fillOfficialIrsForms } from "../../../src/export/acroform-filler.js";
import { capitalFormsNeeded } from "../../../src/export/federal/capital-form-amounts.js";
import { mapForm1040Fields, mapForm8949Sheets, mapScheduleDFields } from "../../../src/export/federal/irs-field-maps.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { checkDraft, checkInput } from "./form1040-and-8949-checks.js";
import { type Checked, type LotDraft, MODES, SWEEP_RESIDUES, assertCents, compareValues, sheetValues } from "./shared.js";
import { PDFDocument, ParseSpeeds } from "pdf-lib";

export function sale(
  fields: Partial<LotDraft> & Pick<LotDraft, "id" | "description" | "proceedsCents" | "costBasisCents">,
): LotDraft {
  return {
    id: fields.id,
    description: fields.description,
    proceedsCents: fields.proceedsCents,
    costBasisCents: fields.costBasisCents,
    source: fields.source ?? "1099-b",
    broker: fields.broker ?? "Broker",
    term: fields.term ?? "short",
    covered: fields.covered ?? true,
    reportedOn1099B: fields.reportedOn1099B,
    washSaleDisallowedCents: fields.washSaleDisallowedCents,
    adjustmentCents: fields.adjustmentCents,
    adjustmentCode: fields.adjustmentCode,
  };
}

function residueDraft(i: number, j: number, mode: RoundingMode): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    roundingMode: mode,
    k1ShortTermCapitalGainCents: 1_000 + i - 50,
    priorShortTermLossCarryforwardCents: 200 + j,
    form4797Section1231GainCents: 500 + i,
    k1LongTermCapitalGainCents: 1_200 + j - 50,
    priorLongTermLossCarryforwardCents: 300 + i,
    form1099Divs: [
      { id: "d1", payer: "CapGainFund", box1aOrdinaryDividendsCents: 2_000 + i, box2aCapitalGainDistCents: 400 + j },
    ],
    capitalLots: [
      sale({ id: "a", description: "LOT-A", proceedsCents: 100_000 + i, costBasisCents: 40_000 + j, adjustmentCents: 15_000 + i - 50, adjustmentCode: "B" }),
      sale({ id: "b", description: "LOT-B", covered: false, proceedsCents: 200_000 + j, costBasisCents: 80_000 + i, adjustmentCents: -(20_000 + j), adjustmentCode: "W" }),
      sale({ id: "c", description: "LOT-C", covered: true, reportedOn1099B: false, proceedsCents: 50_000 + i, costBasisCents: 30_000 + j }),
      sale({ id: "g", description: "LOT-G", source: "crypto", covered: true, proceedsCents: 31_000 + i, costBasisCents: 10_000 + j }),
      sale({ id: "h", description: "LOT-H", source: "crypto", covered: false, proceedsCents: 32_000 + i, costBasisCents: 10_000 + j }),
      sale({ id: "i", description: "LOT-I", source: "crypto", covered: false, reportedOn1099B: false, proceedsCents: 25_000 + j, costBasisCents: 10_000 + i }),
      sale({ id: "d", description: "LOT-D", term: "long", proceedsCents: 120_000 + i, costBasisCents: 60_000 + j, washSaleDisallowedCents: 500 + i }),
      sale({ id: "e", description: "LOT-E", term: "long", covered: false, proceedsCents: 90_000 + j, costBasisCents: 50_000 + i, adjustmentCents: 1_000 + j, adjustmentCode: "B" }),
      sale({ id: "f", description: "LOT-F", term: "long", reportedOn1099B: false, proceedsCents: 40_000 + i, costBasisCents: 20_000 + j }),
      sale({ id: "j", description: "LOT-J", source: "crypto", term: "long", covered: true, proceedsCents: 33_000 + i, costBasisCents: 10_000 + j }),
      sale({ id: "k", description: "LOT-K", source: "crypto", term: "long", covered: false, proceedsCents: 34_000 + i, costBasisCents: 10_000 + j }),
      sale({ id: "l", description: "LOT-L", source: "crypto", term: "long", covered: false, reportedOn1099B: false, proceedsCents: 30_000 + j, costBasisCents: 15_000 + i }),
    ],
  };
}

function bugPair(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    capitalLots: [
      sale({ id: "a", description: "BUG-A", proceedsCents: 149, costBasisCents: 0 }),
      sale({ id: "b", description: "BUG-B", proceedsCents: 149, costBasisCents: 0 }),
    ],
  };
}

function bFormDrafts(): Array<{ label: string; draft: TaxReturnInputDraft }> {
  const wage = (cents: number, owner: "primary" | "spouse" = "primary") => ({
    id: `w2-${owner}`, employer: "Synthetic", owner, box1WagesCents: cents, box2FedWithheldCents: 1_500_049,
  });
  const lots = bugPair().capitalLots ?? [];
  const retirement: TaxReturnInputDraft = {
    taxYear: 2025,
    w2s: [wage(9_000_049)],
    capitalLots: lots,
    form1099Rs: [
      { id: "ira", payer: "Synthetic", box1GrossDistributionCents: 1_000_050, box4FedWithheldCents: 100_049, box7DistributionCode: "1", iraSepSimple: true },
      { id: "conv", payer: "Synthetic", box1GrossDistributionCents: 2_000_049, box7DistributionCode: "2", iraSepSimple: true, isRothConversion: true },
      { id: "pen", payer: "Synthetic", box1GrossDistributionCents: 3_000_050, box2aTaxableAmountCents: 2_400_049, box4FedWithheldCents: 300_050, box7DistributionCode: "7" },
      { id: "roll", payer: "Synthetic", box1GrossDistributionCents: 500_000, box7DistributionCode: "G" },
    ],
    form8606: { nondeductibleBasisCents: 600_049, yearEndTraditionalIraValueCents: 1_800_050, rothConversionCents: 2_000_049, traditionalIraDistributionsCents: 1_000_050 },
  };
  const selfEmployed: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "mfs",
    capitalLots: lots,
    form1099Necs: [
      { id: "nec-p", payer: "Synthetic", owner: "primary", box1NonemployeeCompensationCents: 6_500_049, box4FedWithheldCents: 50_049 },
      { id: "nec-s", payer: "Synthetic", owner: "spouse", box1NonemployeeCompensationCents: 4_000_050, box4FedWithheldCents: 40_050 },
    ],
    form1099Miscs: [
      { id: "misc-se", payer: "Synthetic", box3OtherIncomeCents: 800_049, subjectToSeTax: true, box4FedWithheldCents: 10_049 },
      { id: "misc", payer: "Synthetic", box1RentsCents: 900_050, box3OtherIncomeCents: 300_049, box8SubstitutePaymentsCents: 20_050, box4FedWithheldCents: 30_050 },
    ],
  };
  const amt: TaxReturnInputDraft = {
    taxYear: 2025, filingStatus: "single", capitalLots: lots, w2s: [wage(12_000_049)],
    isoBargainElementCents: 40_000_050,
  };
  const amtCredit: TaxReturnInputDraft = {
    taxYear: 2025, filingStatus: "single", capitalLots: lots, w2s: [wage(18_000_049)],
    priorYearAmtCreditCents: 900_049,
  };
  const care: TaxReturnInputDraft = {
    taxYear: 2025, filingStatus: "mfj", capitalLots: lots, w2s: [wage(7_000_049), wage(3_000_050, "spouse")],
    dependentCareExpensesCents: 700_049, dependentCareQualifyingPersons: 2,
    federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }, { qualifyingChildUnder17: true }] },
  };
  const obbb: TaxReturnInputDraft = {
    taxYear: 2025, filingStatus: "mfj", capitalLots: lots, w2s: [wage(11_000_049)],
    obbbDeductions: {
      qualifiedTipsCents: 900_049, qualifiedOvertimeCents: 600_050, primaryAge65OrOlder: true,
      spouseAge65OrOlder: true, qualifiedAutoLoanInterestCents: 400_049,
    },
  };
  const combined: TaxReturnInputDraft = {
    ...retirement, ...care, ...obbb,
    filingStatus: "mfj",
    w2s: [wage(9_000_049), wage(4_000_050, "spouse")],
    form1099Rs: retirement.form1099Rs,
    form8606: retirement.form8606,
    form1099Necs: selfEmployed.form1099Necs,
    form1099Miscs: selfEmployed.form1099Miscs,
    isoBargainElementCents: 30_000_049,
    priorYearAmtCreditCents: 200_050,
  };
  return [
    { label: "b-retirement", draft: retirement },
    { label: "b-nec-misc", draft: selfEmployed },
    { label: "b-amt", draft: amt },
    { label: "b-amt-credit", draft: amtCredit },
    { label: "b-care", draft: care },
    { label: "b-taxable-care", draft: { ...care, employerDependentCareBenefitsCents: 650_049, dependentCareExpensesCents: 380_050 } },
    { label: "b-hsa-distribution", draft: {
      ...care, hsa: { coverage: "self", eligibleMonths: 4, directContributionsCents: 200_049 },
      form1099SAs: [{ box1GrossDistributionCents: 125_050, qualifiedMedicalExpensesCents: 50_049 }],
    } },
    { label: "b-obbb", draft: obbb },
    { label: "b-combined", draft: combined },
  ];
}

export function sweepBForms(): number {
  let runs = 0;
  const seen = { amt: false, amtCredit: false, care: false, obbb: false, penalty: false, ira: false, pension: false, other: false };
  for (const mode of MODES) {
    for (const { label, draft } of bFormDrafts()) {
      const input = TaxReturnInputSchema.parse({ ...draft, roundingMode: mode });
      const result = calculateReturn(input);
      checkInput(input, result, `${label}:${mode}`);
      const engine = result.federal;
      seen.amt ||= engine.amtCents > 0;
      seen.amtCredit ||= engine.priorYearAmtCreditUsedCents > 0;
      seen.care ||= engine.childAndDependentCareCreditCents > 0;
      seen.obbb ||= engine.obbbDeductionsCents > 0;
      seen.penalty ||= engine.earlyDistributionPenaltyCents > 0;
      seen.ira ||= (engine.form8606?.taxableConversionCents ?? 0) > 0;
      seen.pension ||= input.form1099Rs.some((form) => !form.iraSepSimple && (form.box2aTaxableAmountCents ?? 0) > 0);
      seen.other ||= engine.otherIncomeCents > 0;
      runs++;
    }
  }
  const missing = Object.entries(seen).filter(([, hit]) => !hit).map(([path]) => path);
  if (missing.length > 0) throw new Error(`B-form vectors did not exercise: ${missing.join(", ")}`);
  return runs;
}

function pageLots(count: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    capitalLots: Array.from({ length: count }, (_, index) => sale({
      id: `p${index}`,
      description: `P${index}`,
      proceedsCents: 149,
      costBasisCents: 0,
    })),
  };
}

function allBoxes(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    capitalLots: [
      sale({
        id: "A",
        description: "BOX-A",
        proceedsCents: 1_000_000,
        costBasisCents: 2_500_000,
        washSaleDisallowedCents: 500_000,
      }),
      sale({
        id: "B",
        description: "BOX-B",
        covered: false,
        proceedsCents: 400_000,
        costBasisCents: 100_000,
        adjustmentCents: 0,
      }),
      sale({
        id: "C",
        description: "BOX-C",
        covered: true,
        reportedOn1099B: false,
        proceedsCents: 149,
        costBasisCents: 0,
        adjustmentCode: "B",
        adjustmentCents: -149,
      }),
      sale({
        id: "I",
        description: "BOX-I",
        source: "crypto",
        covered: false,
        proceedsCents: 149,
        costBasisCents: 0,
      }),
      sale({
        id: "D",
        description: "BOX-D",
        term: "long",
        proceedsCents: 800_000,
        costBasisCents: 300_000,
        adjustmentCode: "W",
        adjustmentCents: 50_000,
      }),
      sale({
        id: "E",
        description: "BOX-E",
        term: "long",
        covered: false,
        proceedsCents: 600_000,
        costBasisCents: 600_000,
        adjustmentCode: "BW",
        adjustmentCents: -400_000,
      }),
      sale({
        id: "F",
        description: "BOX-F",
        term: "long",
        reportedOn1099B: false,
        proceedsCents: 200_000,
        costBasisCents: 250_000,
        adjustmentCode: "B",
        adjustmentCents: 125_000,
      }),
      sale({
        id: "L",
        description: "BOX-L",
        source: "crypto",
        term: "long",
        covered: false,
        proceedsCents: 90_000,
        costBasisCents: 10_000,
      }),
    ],
  };
}

interface Witness {
  label: string;
  draft: TaxReturnInputDraft;
  pin: (checked: Checked, mode: RoundingMode) => void;
}

const witnesses: Witness[] = [
  {
    label: "bug-pair",
    draft: bugPair(),
    pin: (checked, mode) => {
      assertCents("bug-pair 8949", checked.form8949AProceeds, mode === "wholeDollar" ? 300n : 298n);
      assertCents("bug-pair schedule D", checked.line1bProceeds, mode === "wholeDollar" ? 300n : 298n);
    },
  },
  {
    label: "loss-round",
    draft: {
      taxYear: 2025,
      capitalLots: [
        sale({ id: "a", description: "LOSS-A", proceedsCents: 0, costBasisCents: 149 }),
        sale({ id: "b", description: "LOSS-B", proceedsCents: 0, costBasisCents: 149 }),
      ],
    },
    pin: (checked, mode) => assertCents("loss-round basis", checked.line1bBasis, mode === "wholeDollar" ? 300n : 298n),
  },
  {
    label: "loss-cap-mfj",
    draft: {
      taxYear: 2025,
      filingStatus: "mfj",
      capitalLots: [sale({ id: "loss", description: "BIG-LOSS", term: "long", proceedsCents: 0, costBasisCents: 500_000 })],
    },
    pin: (checked) => {
      assertCents("mfj line 16", checked.line16, -500_000n);
      assertCents("mfj line 7a", checked.line7a, -300_000n);
    },
  },
  {
    label: "loss-cap-mfs",
    draft: {
      taxYear: 2025,
      filingStatus: "mfs",
      capitalLots: [sale({ id: "loss", description: "BIG-LOSS", term: "long", proceedsCents: 0, costBasisCents: 500_000 })],
    },
    pin: (checked) => {
      assertCents("mfs line 16", checked.line16, -500_000n);
      assertCents("mfs line 7a", checked.line7a, -150_000n);
    },
  },
  {
    label: "non-8949",
    draft: {
      taxYear: 2025,
      k1ShortTermCapitalGainCents: 149,
      priorShortTermLossCarryforwardCents: 149,
      form4797Section1231GainCents: 250,
      k1LongTermCapitalGainCents: 149,
      priorLongTermLossCarryforwardCents: 50,
      form1099Divs: [
        { id: "d1", payer: "One", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: 149 },
        { id: "d2", payer: "Two", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: 149 },
      ],
    },
    pin: (checked, mode) => assertCents("non-8949 line 7a", checked.line7a, mode === "wholeDollar" ? 600n : 647n),
  },
  {
    label: "combine-ci",
    draft: {
      taxYear: 2025,
      capitalLots: [
        sale({ id: "c", description: "BOX-C-149", reportedOn1099B: false, proceedsCents: 149, costBasisCents: 0 }),
        sale({ id: "i", description: "BOX-I-149", source: "crypto", covered: false, reportedOn1099B: false, proceedsCents: 149, costBasisCents: 0 }),
      ],
    },
    pin: (checked, mode) => assertCents("line 3 proceeds", checked.line3Proceeds, mode === "wholeDollar" ? 300n : 298n),
  },
  {
    label: "legacy-wash",
    draft: {
      taxYear: 2025,
      capitalLots: [sale({
        id: "w",
        description: "WASH",
        proceedsCents: 1_000,
        costBasisCents: 2_500,
        washSaleDisallowedCents: 800,
      })],
    },
    pin: (checked) => assertCents("legacy wash line 7a", checked.line7a, -700n),
  },
  {
    label: "explicit-zero",
    draft: {
      taxYear: 2025,
      capitalLots: [sale({
        id: "z",
        description: "ZERO-ADJ",
        proceedsCents: 500,
        costBasisCents: 200,
        adjustmentCents: 0,
      })],
    },
    pin: (checked) => assertCents("explicit zero line 7a", checked.line7a, 300n),
  },
  {
    label: "signed-bw",
    draft: {
      taxYear: 2025,
      capitalLots: [sale({
        id: "bw",
        description: "CODE-BW",
        proceedsCents: 100_000,
        costBasisCents: 100_000,
        adjustmentCode: "BW",
        adjustmentCents: -123_456,
      })],
    },
    pin: (checked, mode) => assertCents("BW line 7a", checked.line7a, mode === "wholeDollar" ? -123_500n : -123_456n),
  },
  {
    label: "both-gains",
    draft: {
      taxYear: 2025,
      capitalLots: [
        sale({ id: "s", description: "ST-GAIN", proceedsCents: 10_000, costBasisCents: 0 }),
        sale({ id: "l", description: "LT-GAIN", term: "long", proceedsCents: 10_000, costBasisCents: 0 }),
      ],
    },
    pin: (checked) => assertCents("both gains line 7a", checked.line7a, 20_000n),
  },
  { label: "pages-0", draft: pageLots(0), pin: (checked) => assertCents("pages", BigInt(checked.part1Pages), 0n) },
  { label: "pages-1", draft: pageLots(1), pin: (checked) => assertCents("pages", BigInt(checked.part1Pages), 1n) },
  { label: "pages-11", draft: pageLots(11), pin: (checked) => assertCents("pages", BigInt(checked.part1Pages), 1n) },
  { label: "pages-12", draft: pageLots(12), pin: (checked) => assertCents("pages", BigInt(checked.part1Pages), 2n) },
  {
    label: "pages-23",
    draft: pageLots(23),
    pin: (checked, mode) => {
      assertCents("pages", BigInt(checked.part1Pages), 3n);
      assertCents("23-lot 8949", checked.form8949AProceeds, mode === "wholeDollar" ? 3_400n : 3_427n);
      assertCents("23-lot proceeds", checked.line1bProceeds, mode === "wholeDollar" ? 3_400n : 3_427n);
    },
  },
  {
    label: "all-boxes",
    draft: allBoxes(),
    pin: (checked) => assertCents("all boxes line 7a", checked.line7a, -300_000n),
  },
  {
    label: "hundred-149",
    draft: pageLots(100),
    pin: (checked) => {
      assertCents("100-lot 8949", checked.form8949AProceeds, 14_900n);
      assertCents("100-lot line 7a", checked.line7a, 14_900n);
      assertCents("100-lot line 9", checked.line9, 14_900n);
      assertCents("100-lot line 11", checked.line11, 14_900n);
    },
  },
  {
    label: "cross-box-half",
    draft: {
      taxYear: 2025,
      capitalLots: [
        sale({ id: "a", description: "HALF-A", proceedsCents: 50, costBasisCents: 0 }),
        sale({ id: "b", description: "HALF-B", covered: false, proceedsCents: 50, costBasisCents: 0 }),
      ],
    },
    pin: (checked, mode) => {
      const perBoxTotal = mode === "wholeDollar" ? 200n : 100n;
      assertCents("half line 7a", checked.line7a, perBoxTotal);
      assertCents("half line 9", checked.line9, perBoxTotal);
      assertCents("half line 11", checked.line11, perBoxTotal);
      assertCents("half line 1b", checked.line1bProceeds, mode === "wholeDollar" ? 100n : 50n);
    },
  },
];

export async function readBackPdf(draft: TaxReturnInputDraft, label: string, templates: OfficialIrsTemplates): Promise<number> {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  checkInput(input, result, label);
  const plan = mapForm8949Sheets(input, result);
  const filled = await fillOfficialIrsForms(input, result, templates);
  const missing = filled.warnings.filter((warning) => warning.includes("missing AcroForm"));
  if (missing.length > 0) throw new Error(`${label}: ${missing.join("; ")}`);
  const form = (await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
  const names = form.getFields().map((field) => field.getName());
  if (new Set(names).size !== names.length) throw new Error(`${label}: duplicate AcroForm field names`);
  const capital = capitalFormsNeeded(input, result);
  let compared = compareValues(form, "f1040", mapForm1040Fields(input, result), label);
  if (capital.scheduleD) {
    compared += compareValues(form, "f1040sd", mapScheduleDFields(input, result), label);
  } else if (names.some((name) => name.startsWith("f1040sd."))) {
    throw new Error(`${label}: unexpected f1040sd`);
  }
  plan.sheets.forEach((sheet, index) => {
    const prefix = index === 0 ? "f8949" : `f8949_${index + 1}`;
    if (!names.some((name) => name.startsWith(`${prefix}.`))) throw new Error(`${label}: missing ${prefix}`);
    compared += compareValues(form, prefix, sheetValues(sheet), label);
  });
  const extra = `f8949_${plan.sheets.length + 1}.`;
  if (names.some((name) => name.startsWith(extra))) throw new Error(`${label}: unexpected ${extra}`);
  if (capital.form8949 && !names.some((name) => name.startsWith("f8949."))) {
    throw new Error(`${label}: Form 8949 page was not copied`);
  }
  if (!capital.form8949 && names.some((name) => name.startsWith("f8949."))) {
    throw new Error(`${label}: unexpected f8949`);
  }
  return compared;
}

export function pinWitnesses(): number {
  let runs = 0;
  for (const mode of MODES) {
    for (const witness of witnesses) {
      const checked = checkDraft({ ...witness.draft, roundingMode: mode }, `${witness.label}:${mode}`);
      witness.pin(checked, mode);
      runs++;
    }
  }
  return runs;
}

export function sweepResidues(): number {
  let runs = 0;
  for (const mode of MODES) {
    for (const i of SWEEP_RESIDUES) {
      for (const j of SWEEP_RESIDUES) {
        checkDraft(residueDraft(i, j, mode), `residue ${mode} ${i},${j}`);
        runs++;
      }
    }
  }
  return runs;
}

export function pdfVectors(): Array<{ label: string; draft: TaxReturnInputDraft }> {
  return [
    { label: "pdf-0", draft: { ...pageLots(0), roundingMode: "wholeDollar" } },
    { label: "pdf-1", draft: { ...pageLots(1), roundingMode: "wholeDollar" } },
    { label: "pdf-11", draft: { ...pageLots(11), roundingMode: "wholeDollar" } },
    { label: "pdf-12", draft: { ...pageLots(12), roundingMode: "wholeDollar" } },
    { label: "pdf-23", draft: { ...pageLots(23), roundingMode: "wholeDollar" } },
    { label: "pdf-boxes", draft: { ...allBoxes(), roundingMode: "wholeDollar" } },
    { label: "pdf-cents", draft: { ...bugPair(), roundingMode: "cents" } },
    ...bFormDrafts().flatMap(({ label, draft }) => MODES.map((mode) => ({
      label: `pdf-${label}-${mode}`, draft: { ...draft, roundingMode: mode },
    }))),
  ];
}

