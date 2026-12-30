import { d } from "../../core/index.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";

type ArLowIncomeTier = "single" | "hohOneOrLess" | "hohTwoOrMore" | "mfjOneOrLess" | "mfjTwoOrMore";

interface ArLowIncomeBandTable {
  zeroMaxDollars: number;
  firstToDollars: number;
  ceilingDollars: number;
  taxesDollars: readonly number[];
}

const AR_2022_LOW_INCOME: Record<ArLowIncomeTier, ArLowIncomeBandTable> = {
  single: {
    zeroMaxDollars: 13446,
    firstToDollars: 13500,
    ceilingDollars: 16000,
    taxesDollars: [26, 33, 40, 47, 54, 61, 68, 75, 82, 89, 96, 103, 110, 117, 124, 131, 138, 145, 152, 159, 166, 173, 180, 187, 194, 201],
  },
  hohOneOrLess: {
    zeroMaxDollars: 19117,
    firstToDollars: 19200,
    ceilingDollars: 23300,
    taxesDollars: [
      62, 72, 81, 90, 100, 109, 119, 128, 137, 147, 156, 166, 175, 184, 194, 203, 213, 222, 231, 241, 250, 260, 269, 278, 288, 297, 307,
      316, 325, 335, 344, 354, 363, 372, 382, 391, 401, 410, 419, 429, 438, 448,
    ],
  },
  hohTwoOrMore: {
    zeroMaxDollars: 22789,
    firstToDollars: 22800,
    ceilingDollars: 26600,
    taxesDollars: [
      86, 98, 110, 123, 135, 148, 160, 172, 185, 197, 210, 222, 234, 247, 259, 272, 284, 296, 309, 321, 334, 346, 358, 371, 383, 396, 408,
      420, 433, 445, 458, 470, 482, 495, 507, 520, 532, 544, 557,
    ],
  },
  mfjOneOrLess: {
    zeroMaxDollars: 22675,
    firstToDollars: 22700,
    ceilingDollars: 26700,
    taxesDollars: [
      71, 82, 92, 103, 113, 123, 134, 144, 155, 165, 175, 186, 196, 207, 217, 227, 238, 248, 259, 269, 279, 290, 300, 311, 321, 331, 342,
      352, 363, 373, 383, 394, 404, 415, 425, 435, 446, 456, 467, 477, 487,
    ],
  },
  mfjTwoOrMore: {
    zeroMaxDollars: 27291,
    firstToDollars: 27300,
    ceilingDollars: 33100,
    taxesDollars: [
      102, 112, 123, 133, 143, 154, 164, 175, 185, 195, 206, 216, 227, 237, 247, 258, 269, 281, 293, 305, 316, 328, 340, 352, 364, 376, 388,
      400, 412, 424, 435, 447, 459, 471, 483, 495, 507, 519, 531, 543, 554, 566, 578, 590, 602, 614, 626, 638, 650, 662, 673, 685, 697, 709,
      721, 733, 745, 757, 769,
    ],
  },
};

const AR_2023_LOW_INCOME: Record<ArLowIncomeTier, ArLowIncomeBandTable> = {
  single: {
    zeroMaxDollars: 13849,
    firstToDollars: 13900,
    ceilingDollars: 16500,
    taxesDollars: [
      27, 34, 41, 48, 55, 62, 69, 76, 83, 90, 97, 104, 111, 118, 125, 132, 139, 146, 153, 160, 167, 174, 181, 188, 195, 202, 209,
    ],
  },
  hohOneOrLess: {
    zeroMaxDollars: 19691,
    firstToDollars: 19700,
    ceilingDollars: 23900,
    taxesDollars: [
      64, 73, 82, 92, 101, 111, 120, 129, 139, 148, 158, 167, 176, 186, 195, 205, 214, 223, 233, 242, 252, 261, 270, 280, 289, 299, 308,
      317, 327, 336, 346, 355, 364, 374, 383, 393, 402, 411, 421, 430, 440, 449, 458,
    ],
  },
  hohTwoOrMore: {
    zeroMaxDollars: 23472,
    firstToDollars: 23500,
    ceilingDollars: 27400,
    taxesDollars: [
      89, 102, 114, 127, 139, 151, 164, 176, 189, 201, 213, 226, 238, 251, 263, 275, 288, 300, 313, 325, 337, 350, 362, 375, 387, 399, 412,
      424, 437, 449, 461, 474, 486, 499, 511, 523, 536, 548, 561, 574,
    ],
  },
  mfjOneOrLess: {
    zeroMaxDollars: 23356,
    firstToDollars: 23400,
    ceilingDollars: 27500,
    taxesDollars: [
      72, 83, 93, 104, 114, 124, 135, 145, 156, 166, 176, 187, 197, 208, 218, 228, 239, 249, 260, 270, 280, 291, 301, 312, 322, 332, 343,
      353, 364, 374, 384, 395, 405, 416, 426, 436, 447, 457, 468, 478, 488, 499,
    ],
  },
  mfjTwoOrMore: {
    zeroMaxDollars: 28110,
    firstToDollars: 28200,
    ceilingDollars: 34100,
    taxesDollars: [
      105, 115, 126, 136, 147, 157, 167, 178, 188, 199, 209, 219, 230, 240, 251, 261, 272, 284, 295, 307, 319, 331, 342, 354, 366, 377, 389,
      401, 412, 424, 436, 448, 459, 471, 483, 494, 506, 518, 529, 541, 553, 565, 576, 588, 600, 611, 623, 635, 646, 658, 670, 682, 693, 705,
      717, 728, 740, 752, 763, 775,
    ],
  },
};

const AR_2024_LOW_INCOME: Record<ArLowIncomeTier, ArLowIncomeBandTable> = {
  single: {
    zeroMaxDollars: 14265,
    firstToDollars: 14300,
    ceilingDollars: 17000,
    taxesDollars: [
      27, 34, 41, 48, 55, 62, 69, 76, 83, 90, 97, 104, 111, 118, 125, 132, 139, 146, 153, 160, 167, 174, 181, 188, 195, 202, 209, 216,
    ],
  },
  hohOneOrLess: {
    zeroMaxDollars: 20282,
    firstToDollars: 20300,
    ceilingDollars: 24600,
    taxesDollars: [
      65, 75, 84, 93, 103, 112, 122, 131, 140, 150, 159, 169, 178, 187, 197, 206, 216, 225, 234, 244, 253, 263, 272, 281, 291, 300, 310,
      319, 328, 338, 347, 357, 366, 375, 385, 394, 404, 413, 422, 432, 441, 451, 460, 469,
    ],
  },
  hohTwoOrMore: {
    zeroMaxDollars: 24176,
    firstToDollars: 24200,
    ceilingDollars: 28200,
    taxesDollars: [
      92, 104, 116, 129, 141, 154, 166, 178, 191, 203, 216, 228, 240, 253, 265, 278, 290, 302, 315, 327, 340, 352, 364, 377, 389, 402, 414,
      426, 439, 451, 464, 476, 488, 501, 513, 526, 538, 550, 563, 575, 588,
    ],
  },
  mfjOneOrLess: {
    zeroMaxDollars: 24057,
    firstToDollars: 24100,
    ceilingDollars: 28300,
    taxesDollars: [
      75, 85, 95, 106, 116, 127, 137, 147, 158, 168, 179, 189, 199, 210, 220, 231, 241, 251, 262, 272, 283, 293, 303, 314, 324, 335, 345,
      355, 366, 376, 387, 397, 407, 418, 428, 439, 449, 459, 470, 480, 491, 501, 511,
    ],
  },
  mfjTwoOrMore: {
    zeroMaxDollars: 28953,
    firstToDollars: 29000,
    ceilingDollars: 35100,
    taxesDollars: [
      108, 118, 129, 139, 150, 160, 170, 181, 191, 202, 212, 222, 233, 243, 254, 264, 275, 286, 296, 307, 318, 329, 340, 351, 362, 373, 384,
      395, 405, 416, 427, 438, 449, 460, 471, 482, 493, 504, 514, 525, 536, 547, 558, 569, 580, 591, 602, 613, 623, 634, 645, 656, 667, 678,
      689, 700, 711, 722, 732, 743, 754, 765,
    ],
  },
};

const AR_2025_LOW_INCOME: Record<ArLowIncomeTier, ArLowIncomeBandTable> = {
  single: {
    zeroMaxDollars: 14643,
    firstToDollars: 14700,
    ceilingDollars: 17500,
    taxesDollars: [
      29, 33, 40, 47, 54, 61, 68, 75, 82, 89, 96, 103, 110, 117, 124, 131, 138, 145, 152, 159, 166, 173, 180, 187, 194, 201, 208, 215, 222,
    ],
  },
  hohOneOrLess: {
    zeroMaxDollars: 20820,
    firstToDollars: 20900,
    ceilingDollars: 25300,
    taxesDollars: [
      67, 77, 86, 95, 105, 114, 124, 133, 142, 152, 161, 171, 180, 189, 199, 208, 218, 227, 236, 246, 255, 265, 274, 283, 293, 302, 312,
      321, 330, 340, 349, 359, 368, 377, 387, 396, 406, 415, 424, 434, 443, 453, 462, 471, 481,
    ],
  },
  hohTwoOrMore: {
    zeroMaxDollars: 24818,
    firstToDollars: 24900,
    ceilingDollars: 29000,
    taxesDollars: [
      94, 107, 119, 132, 144, 156, 169, 181, 194, 206, 218, 231, 243, 256, 268, 280, 293, 305, 318, 330, 342, 355, 367, 380, 392, 404, 417,
      429, 442, 454, 466, 479, 491, 504, 516, 528, 541, 553, 566, 578, 590, 603,
    ],
  },
  mfjOneOrLess: {
    zeroMaxDollars: 24695,
    firstToDollars: 24700,
    ceilingDollars: 29000,
    taxesDollars: [
      77, 87, 98, 108, 118, 129, 139, 150, 160, 170, 181, 191, 202, 212, 222, 233, 243, 254, 264, 274, 285, 295, 306, 316, 326, 337, 347,
      358, 368, 378, 389, 399, 410, 420, 430, 441, 451, 462, 472, 482, 493, 503, 514, 524,
    ],
  },
  mfjTwoOrMore: {
    zeroMaxDollars: 29722,
    firstToDollars: 29800,
    ceilingDollars: 36100,
    taxesDollars: [
      111, 122, 132, 143, 153, 163, 174, 184, 195, 205, 215, 226, 236, 247, 257, 267, 278, 289, 300, 311, 322, 333, 343, 354, 365, 376, 387,
      398, 409, 420, 431, 442, 452, 463, 474, 485, 496, 507, 518, 529, 540, 551, 561, 572, 583, 594, 605, 616, 627, 638, 649, 660, 670, 681,
      692, 703, 714, 725, 736, 747, 758, 769, 779, 790,
    ],
  },
};

const AR_2026_LOW_INCOME: Record<ArLowIncomeTier, ArLowIncomeBandTable> = {
  single: {
    zeroMaxDollars: 15082,
    firstToDollars: 15100,
    ceilingDollars: 18000,
    taxesDollars: [
      29, 36, 43, 50, 57, 64, 71, 78, 85, 92, 99, 106, 113, 120, 127, 134, 141, 148, 155, 162, 169, 176, 183, 190, 197, 204, 211, 218, 225,
      232,
    ],
  },
  hohOneOrLess: {
    zeroMaxDollars: 21445,
    firstToDollars: 21500,
    ceilingDollars: 26100,
    taxesDollars: [
      69, 79, 88, 98, 107, 116, 126, 135, 145, 154, 163, 173, 182, 192, 201, 210, 220, 229, 239, 248, 257, 267, 276, 286, 295, 304, 314,
      323, 333, 342, 351, 361, 370, 380, 389, 398, 408, 417, 427, 436, 445, 455, 464, 474, 483, 492, 502,
    ],
  },
  hohTwoOrMore: {
    zeroMaxDollars: 25562,
    firstToDollars: 25600,
    ceilingDollars: 29900,
    taxesDollars: [
      97, 109, 122, 134, 146, 159, 171, 184, 196, 208, 221, 233, 246, 258, 270, 283, 295, 308, 320, 332, 345, 357, 370, 382, 394, 407, 419,
      432, 444, 456, 469, 481, 494, 506, 518, 531, 543, 556, 568, 580, 593, 605, 618, 630,
    ],
  },
  mfjOneOrLess: {
    zeroMaxDollars: 25436,
    firstToDollars: 25500,
    ceilingDollars: 30000,
    taxesDollars: [
      80, 91, 101, 112, 122, 132, 143, 153, 164, 174, 184, 195, 205, 216, 226, 236, 247, 257, 268, 278, 288, 299, 309, 320, 330, 340, 351,
      361, 372, 382, 392, 403, 413, 424, 434, 444, 455, 465, 476, 486, 496, 507, 517, 528, 538, 548,
    ],
  },
  mfjTwoOrMore: {
    zeroMaxDollars: 30613,
    firstToDollars: 30700,
    ceilingDollars: 37200,
    taxesDollars: [
      115, 126, 136, 146, 157, 167, 178, 188, 198, 209, 219, 230, 240, 250, 261, 271, 282, 292, 303, 314, 324, 335, 346, 357, 367, 378, 389,
      399, 410, 421, 431, 442, 453, 464, 474, 485, 496, 506, 517, 528, 538, 549, 560, 571, 581, 592, 603, 613, 624, 635, 645, 656, 667, 678,
      688, 699, 710, 720, 731, 742, 752, 763, 774, 785, 795, 806,
    ],
  },
};

export const AR_LOW_INCOME_TABLES: Record<TaxYear, Record<ArLowIncomeTier, ArLowIncomeBandTable>> = {
  2022: AR_2022_LOW_INCOME,
  2023: AR_2023_LOW_INCOME,
  2024: AR_2024_LOW_INCOME,
  2025: AR_2025_LOW_INCOME,
  2026: AR_2026_LOW_INCOME,
};

export function arLowIncomeTableTaxCents(taxYear: TaxYear, tier: ArLowIncomeTier, agiCents: number): number {
  const table = AR_LOW_INCOME_TABLES[taxYear][tier];
  const agiDollars = Math.floor(Math.max(0, agiCents) / 100);
  if (agiDollars <= table.zeroMaxDollars) return 0;
  if (agiDollars <= table.firstToDollars) return d(table.taxesDollars[0] ?? 0);
  const bandIndex = 1 + Math.floor((agiDollars - table.firstToDollars - 1) / 100);
  const clampedIndex = Math.min(bandIndex, table.taxesDollars.length - 1);
  return d(table.taxesDollars[clampedIndex] ?? 0);
}

export const AR_ADDITIONAL_CREDIT_FULL_DOLLARS: Record<TaxYear, number> = {
  2022: 24_300,
  2023: 25_000,
  2024: 25_800,
  2025: 26_500,
  2026: 27_300,
};

export function arAdditionalCreditPerPersonCents(taxYear: TaxYear, taxableIncomeCents: number): number {
  const fullDollars = AR_ADDITIONAL_CREDIT_FULL_DOLLARS[taxYear];
  const cutoffCents = d(fullDollars + 1_100);
  if (taxableIncomeCents > cutoffCents) return 0;
  const fullCents = d(fullDollars);
  const perFilerDollars = taxableIncomeCents <= fullCents ? 60 : Math.max(0, 60 - Math.ceil((taxableIncomeCents - fullCents) / d(100)) * 5);
  return d(perFilerDollars);
}

export function arAdditionalQualifiedCreditCents(taxYear: TaxYear, filers: number, taxableIncomeCents: number): number {
  return arAdditionalCreditPerPersonCents(taxYear, taxableIncomeCents) * filers;
}

const LOW_INCOME_TIER_KEY: Record<FilingStatus, "single" | "hoh" | "mfj" | null> = { single: "single", hoh: "hoh", mfj: "mfj", mfs: null };

export function arLowIncomeTier(status: FilingStatus, deps: number): ArLowIncomeTier | null {
  const base = LOW_INCOME_TIER_KEY[status];
  if (base === null) return null;
  if (base === "single") return "single";
  if (base === "hoh") return deps >= 2 ? "hohTwoOrMore" : "hohOneOrLess";
  return deps >= 2 ? "mfjTwoOrMore" : "mfjOneOrLess";
}
