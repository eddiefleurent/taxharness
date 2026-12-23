import type { Schedule8812 } from "../../tax/index.js";
import { SCHEDULE_8812_IDENTITY } from "../../tax/index.js";
import type { Federal1040Result } from "../../tax/results.js";
import { type FormFieldValues, formatIrsDollarString } from "../field-format.js";

const page1 = "topmostSubform[0].Page1[0]";
const page2 = "topmostSubform[0].Page2[0]";
const firstPage = (field: number) => `${page1}.f1_${field}[0]`;
const secondPage = (field: number) => `${page2}.f2_${field}[0]`;

export const SCHEDULE_8812_FIELDS = {
  1: firstPage(3),
  "2a": firstPage(4),
  "2b": firstPage(5),
  "2c": firstPage(6),
  "2d": firstPage(7),
  3: firstPage(8),
  4: firstPage(9),
  5: firstPage(10),
  6: `${page1}.Line6ReadOrder[0].f1_11[0]`,
  7: firstPage(12),
  8: firstPage(13),
  9: firstPage(14),
  10: firstPage(15),
  11: firstPage(16),
  12: firstPage(17),
  13: firstPage(18),
  14: firstPage(19),
  "16a": secondPage(2),
  "16b": secondPage(4),
  17: secondPage(5),
  "18a": secondPage(6),
  "18b": secondPage(7),
  19: secondPage(8),
  20: secondPage(9),
  21: secondPage(10),
  22: secondPage(11),
  23: secondPage(12),
  24: secondPage(13),
  25: secondPage(14),
  26: secondPage(15),
  27: secondPage(16),
} satisfies Record<keyof Schedule8812["lines"], string>;

export function mapSchedule8812Fields(federal: Federal1040Result): FormFieldValues {
  const text: Record<string, string> = {};
  const checkboxes: Record<string, boolean> = {};
  const lines = federal.dependentCredits.schedule8812?.lines;
  if (!lines) return { text, checkboxes, warnings: [] };

  const setLine = (field: keyof Schedule8812["lines"], value: number | undefined): void => {
    if (value === undefined) return;
    text[SCHEDULE_8812_FIELDS[field]] = field === 4 || field === 6 ? String(value) : formatIrsDollarString(value, federal.roundingMode);
  };
  setLine(1, lines[1]);
  setLine("2a", lines["2a"]);
  setLine("2b", lines["2b"]);
  setLine("2c", lines["2c"]);
  setLine("2d", lines["2d"]);
  setLine(3, lines[3]);
  setLine(4, lines[4]);
  setLine(5, lines[5]);
  setLine(6, lines[6]);
  setLine(7, lines[7]);
  setLine(8, lines[8]);
  setLine(9, lines[9]);
  setLine(10, lines[10]);
  setLine(11, lines[11]);
  setLine(12, lines[12]);
  setLine(13, lines[13]);
  setLine(14, lines[14]);
  setLine("16a", lines["16a"]);
  setLine("16b", lines["16b"]);
  setLine(17, lines[17]);
  setLine("18a", lines["18a"]);
  setLine("18b", lines["18b"]);
  setLine(19, lines[19]);
  setLine(20, lines[20]);
  setLine(21, lines[21]);
  setLine(22, lines[22]);
  setLine(23, lines[23]);
  setLine(24, lines[24]);
  setLine(25, lines[25]);
  setLine(26, lines[26]);
  setLine(27, lines[27]);
  checkboxes[`${page1}.c1_1[0]`] = lines[12] === undefined;
  checkboxes[`${page1}.c1_1[1]`] = lines[12] !== undefined;
  if (lines["16b"] !== undefined) text[secondPage(3)] = String(lines[4]);
  if (lines[20] !== undefined) {
    checkboxes[`${page2}.c2_1[0]`] = lines[19] === undefined;
    checkboxes[`${page2}.c2_1[1]`] = lines[19] !== undefined;
    checkboxes[`${page2}.c2_2[0]`] = lines[4] < 3;
    checkboxes[`${page2}.c2_2[1]`] = lines[4] >= 3;
  }
  return { text, checkboxes, warnings: [SCHEDULE_8812_IDENTITY.message] };
}
