export const REFERENCE_STATUSES = ["single", "mfj", "hoh", "mfs"] as const;
export type RefStatus = (typeof REFERENCE_STATUSES)[number];

export const REFERENCE_TAX_YEARS = [2022, 2023, 2024, 2025, 2026] as const;
export type RefTaxYear = (typeof REFERENCE_TAX_YEARS)[number];

const D = (dollars: number): number => Math.round(dollars * 100);

interface RefYearRow {
  standardDeduction: Record<RefStatus, number>;
  ordinaryTops: Record<RefStatus, number[]>;
  ltcgTops: Record<RefStatus, [number, number]>;
  qbiThreshold: Record<RefStatus, number>;
  ssWageBase: number;
  qbiPhaseIn: Record<RefStatus, number>;
}

const ROWS: Record<RefTaxYear, RefYearRow> = {
  2022: {
    standardDeduction: { single: 12950, mfj: 25900, hoh: 19400, mfs: 12950 },
    ordinaryTops: {
      single: [10275, 41775, 89075, 170050, 215950, 539900],
      mfj: [20550, 83550, 178150, 340100, 431900, 647850],
      hoh: [14650, 55900, 89050, 170050, 215950, 539900],
      mfs: [10275, 41775, 89075, 170050, 215950, 323925],
    },
    ltcgTops: { single: [41675, 459750], mfj: [83350, 517200], hoh: [55800, 488500], mfs: [41675, 258600] },
    qbiThreshold: { single: 170050, mfj: 340100, hoh: 170050, mfs: 170050 },
    ssWageBase: 147000,
    qbiPhaseIn: { single: 50000, mfj: 100000, hoh: 50000, mfs: 50000 },
  },
  2023: {
    standardDeduction: { single: 13850, mfj: 27700, hoh: 20800, mfs: 13850 },
    ordinaryTops: {
      single: [11000, 44725, 95375, 182100, 231250, 578125],
      mfj: [22000, 89450, 190750, 364200, 462500, 693750],
      hoh: [15700, 59850, 95350, 182100, 231250, 578100],
      mfs: [11000, 44725, 95375, 182100, 231250, 346875],
    },
    ltcgTops: { single: [44625, 492300], mfj: [89250, 553850], hoh: [59750, 523050], mfs: [44625, 276900] },
    qbiThreshold: { single: 182100, mfj: 364200, hoh: 182100, mfs: 182100 },
    ssWageBase: 160200,
    qbiPhaseIn: { single: 50000, mfj: 100000, hoh: 50000, mfs: 50000 },
  },
  2024: {
    standardDeduction: { single: 14600, mfj: 29200, hoh: 21900, mfs: 14600 },
    ordinaryTops: {
      single: [11600, 47150, 100525, 191950, 243725, 609350],
      mfj: [23200, 94300, 201050, 383900, 487450, 731200],
      hoh: [16550, 63100, 100500, 191950, 243700, 609350],
      mfs: [11600, 47150, 100525, 191950, 243725, 365600],
    },
    ltcgTops: { single: [47025, 518900], mfj: [94050, 583750], hoh: [63000, 551350], mfs: [47025, 291850] },
    qbiThreshold: { single: 191950, mfj: 383900, hoh: 191950, mfs: 191950 },
    ssWageBase: 168600,
    qbiPhaseIn: { single: 50000, mfj: 100000, hoh: 50000, mfs: 50000 },
  },
  2025: {
    standardDeduction: { single: 15750, mfj: 31500, hoh: 23625, mfs: 15750 },
    ordinaryTops: {
      single: [11925, 48475, 103350, 197300, 250525, 626350],
      mfj: [23850, 96950, 206700, 394600, 501050, 751600],
      hoh: [17000, 64850, 103350, 197300, 250500, 626350],
      mfs: [11925, 48475, 103350, 197300, 250525, 375800],
    },
    ltcgTops: { single: [48350, 533400], mfj: [96700, 600050], hoh: [64750, 566700], mfs: [48350, 300000] },
    qbiThreshold: { single: 197300, mfj: 394600, hoh: 197300, mfs: 197300 },
    ssWageBase: 176100,
    qbiPhaseIn: { single: 50000, mfj: 100000, hoh: 50000, mfs: 50000 },
  },
  2026: {
    standardDeduction: { single: 16100, mfj: 32200, hoh: 24150, mfs: 16100 },
    ordinaryTops: {
      single: [12400, 50400, 105700, 201775, 256225, 640600],
      mfj: [24800, 100800, 211400, 403550, 512450, 768700],
      hoh: [17700, 67450, 105700, 201750, 256200, 640600],
      mfs: [12400, 50400, 105700, 201775, 256225, 384350],
    },
    ltcgTops: { single: [49450, 545500], mfj: [98900, 613700], hoh: [66200, 579600], mfs: [49450, 306850] },
    qbiThreshold: { single: 201750, mfj: 403500, hoh: 201750, mfs: 201775 },
    ssWageBase: 184500,
    qbiPhaseIn: { single: 75000, mfj: 150000, hoh: 75000, mfs: 75000 },
  },
};

export interface RefYearParams {
  standardDeductionCents: Record<RefStatus, number>;
  ordinaryTopsCents: Record<RefStatus, number[]>;
  ltcgTopsCents: Record<RefStatus, [number, number]>;
  qbiThresholdCents: Record<RefStatus, number>;
  qbiPhaseInCents: Record<RefStatus, number>;
  ssWageBaseCents: number;
}

const mapStatus = (row: Record<RefStatus, number>): Record<RefStatus, number> => ({
  single: D(row.single),
  mfj: D(row.mfj),
  hoh: D(row.hoh),
  mfs: D(row.mfs),
});

export function referenceYearParams(taxYear: RefTaxYear): RefYearParams {
  const row = ROWS[taxYear];
  return {
    standardDeductionCents: mapStatus(row.standardDeduction),
    ordinaryTopsCents: Object.fromEntries(REFERENCE_STATUSES.map((s) => [s, row.ordinaryTops[s].map(D)])) as Record<RefStatus, number[]>,
    ltcgTopsCents: Object.fromEntries(REFERENCE_STATUSES.map((s) => [s, [D(row.ltcgTops[s][0]), D(row.ltcgTops[s][1])]])) as Record<
      RefStatus,
      [number, number]
    >,
    qbiThresholdCents: mapStatus(row.qbiThreshold),
    qbiPhaseInCents: mapStatus(row.qbiPhaseIn),
    ssWageBaseCents: D(row.ssWageBase),
  };
}

export const REFERENCE_ORDINARY_PERCENTS = [10, 12, 22, 24, 32, 35, 37] as const;

export const REFERENCE_STATUTORY = {
  capitalLossLimitCents: { single: D(3000), mfj: D(3000), hoh: D(3000), mfs: D(1500) } as Record<RefStatus, number>,
  niitThresholdCents: { single: D(200000), mfj: D(250000), hoh: D(200000), mfs: D(125000) } as Record<RefStatus, number>,
  additionalMedicareThresholdCents: { single: D(200000), mfj: D(250000), hoh: D(200000), mfs: D(125000) } as Record<RefStatus, number>,
  ctcPhaseoutCents: { single: D(200000), mfj: D(400000), hoh: D(200000), mfs: D(200000) } as Record<RefStatus, number>,
  odcPerDependentCents: D(500),
  ctcPhaseoutStepCents: D(1000),
  ctcPhaseoutReductionCents: D(50),
  actcEarnedFloorCents: D(2500),
  actcEarnedPercent: 15,
  foreignTaxDirectCapCents: { single: D(300), mfj: D(600), hoh: D(300), mfs: D(300) } as Record<RefStatus, number>,
};

export const REFERENCE_SOURCES: readonly string[] = [
  "Rev. Proc. 2021-45 (2022), 2022-38 (2023), 2023-34 (2024), 2024-40 (2025), 2025-32 (2026) standard deduction, ordinary and LTCG breakpoints",
  "Rev. Proc. 2025-32 2026 ordinary brackets and LTCG breakpoints verified against IRS Rev. Proc. 2025-32 §4.03",
  "Rev. Proc. 2025-32 §4.03 / IRC 199A(e)(2): 2026 QBI thresholds ($403,500 MFJ, $201,750 Single/HoH, $201,775 MFS); 2022–2025 non-MFJ thresholds are half-MFJ",
  "IRC 1411 NIIT 3.8% and IRC 3101(b)(2) Additional Medicare 0.9% with statutory thresholds",
  "IRC 24 CTC/ODC and 24(d) ACTC with 2025 amounts under P.L. 119-21",
];
