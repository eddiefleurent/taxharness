type SimpleRow = readonly [
  string,
  2024 | 2025,
  "single" | "mfj" | "mfs" | "qss",
  string,
  "json" | "pdf_extraction",
  number,
  number,
  number?,
  number?,
  number?,
];

export const SIMPLE_ROWS: readonly SimpleRow[] = [
  ["h01-tx-single-2025", 2025, "single", "TX", "json", 8_420_000, 1_180_000],
  ["h02-fl-mfj-2025", 2025, "mfj", "FL", "pdf_extraction", 9_100_000, 1_120_000, undefined, 6_300_000, 740_000],
  ["h03-wa-single-2024", 2024, "single", "WA", "json", 11_850_000, 1_960_000],
  ["h04-ca-single-2025", 2025, "single", "CA", "pdf_extraction", 9_450_000, 1_420_000, 460_000],
  ["h05-ny-mfs-2025", 2025, "mfs", "NY", "json", 7_200_000, 980_000, 380_000],
  ["h06-nc-single-2025", 2025, "single", "NC", "pdf_extraction", 6_840_000, 820_000, 280_000],
  ["h07-il-mfj-2024", 2024, "mfj", "IL", "json", 13_400_000, 1_850_000, 610_000],
  ["h08-ma-qss-2025", 2025, "qss", "MA", "json", 8_950_000, 1_050_000, 410_000],
];

type MoveRow = readonly [
  string,
  "single" | "mfj",
  string,
  number,
  number,
  number,
  string,
  string,
  number,
  number,
  number,
  string,
  (readonly [number, number])?,
];

export const MOVE_ROWS: readonly MoveRow[] = [
  ["h14-move-ny-to-ca-2025", "single", "NY", 4_800_000, 680_000, 260_000, "2025-06-30", "CA", 5_200_000, 740_000, 290_000, "2025-07-01"],
  [
    "h15-move-nj-to-va-2025",
    "mfj",
    "NJ",
    6_000_000,
    780_000,
    220_000,
    "2025-07-01",
    "VA",
    6_000_000,
    710_000,
    260_000,
    "2025-07-02",
    [182, 183],
  ],
  ["h16-move-ma-to-nc-2025", "single", "MA", 4_200_000, 560_000, 205_000, "2025-06-15", "NC", 4_600_000, 620_000, 195_000, "2025-06-16"],
];
