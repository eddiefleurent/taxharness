import {
  computeMoveDateProration,
  dayOfYear,
  daysInTaxYear,
  isoDateFromDayOfYear,
  residentMonthsAtLeast15Days,
  residentMonthsMoreThan15Days,
  validatePartYearMoveDates,
} from "../../src/tax/states/move-dates.ts";

const pad2 = (n) => String(n).padStart(2, "0");
const iso = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
  const startIso = iso(vector.year, vector.sMonth, vector.sDay);
  const endIso = iso(vector.year, vector.eMonth, vector.eDay);
  const pr = computeMoveDateProration(startIso, endIso, vector.year);
  const probeIso = isoDateFromDayOfYear(vector.year, vector.probeDoy);
  const [, pm, pd] = probeIso.split("-").map(Number);
  const months = residentMonthsAtLeast15Days(startIso, endIso, vector.year);
  const months16 = residentMonthsMoreThan15Days(startIso, endIso, vector.year);

  let overlap = 0;
  if (vector.hasSecond) {
    const bStart = iso(vector.year, vector.bStartMonth, vector.bStartDay);
    const bEnd = iso(vector.year, vector.bEndMonth, vector.bEndDay);
    const validation = validatePartYearMoveDates(
      [
        { state: "CA", residency: "part_year", startDate: startIso, endDate: endIso },
        { state: "NY", residency: "part_year", startDate: bStart, endDate: bEnd },
      ],
      vector.year,
    );
    overlap = validation.overlaps.length > 0 ? 1 : 0;
    if (Boolean(overlap) !== validation.hasErrors) {
      throw new Error(`Move-dates hasErrors mismatch for ${JSON.stringify(vector)}`);
    }
  }

  const actual = {
    daysInYear: daysInTaxYear(vector.year),
    startDoy: dayOfYear(startIso),
    endDoy: dayOfYear(endIso),
    probeMonth: pm,
    probeDay: pd,
    ok: pr.ok ? 1 : 0,
    residentDays: pr.ok ? pr.residentDays : 0,
    ratioMillionths: pr.ok ? Math.round(pr.apportionmentRatio * 1_000_000) : 0,
    months15: months === null ? -1 : months,
    months16: months16 === null ? -1 : months16,
    overlap,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State move-dates ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  checked++;
}

console.log(checked);
