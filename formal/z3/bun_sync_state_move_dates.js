import {
  computeMoveDateProration,
  dayOfYear,
  daysInTaxYear,
  isIdahoPartYearMonthsEstimated,
  isoDateFromDayOfYear,
  residentMonthsAtLeast15Days,
  residentMonthsMoreThan15Days,
  resolveIdahoPartYearMonths,
  resolvePartYearResidentDays,
  summarizePartYearAllocation,
  validatePartYearMoveDates,
} from "../../src/tax/states/move-dates.ts";

const pad2 = (n) => String(n).padStart(2, "0");
const iso = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

export function evalStateMoveDatesRow(vector) {
  if (vector.entries) {
    const { entries, year } = vector;
    const entry = entries[0];
    const { startDate, endDate } = entry ?? {};
    return {
      proration: computeMoveDateProration(startDate, endDate, year),
      resolvedResidentDays: resolvePartYearResidentDays(entry, year) ?? null,
      months: resolveIdahoPartYearMonths(entry, year) ?? null,
      estimated: entry ? isIdahoPartYearMonthsEstimated(entry, year) : false,
      m15: residentMonthsAtLeast15Days(startDate, endDate, year),
      m16: residentMonthsMoreThan15Days(startDate, endDate, year),
      doy: dayOfYear(startDate ?? ""),
      iso: isoDateFromDayOfYear(year, vector.probe ?? 1),
      validation: validatePartYearMoveDates(entries, year),
      allocation: summarizePartYearAllocation(entries, year),
    };
  }
  const startIso = iso(vector.year, vector.sMonth, vector.sDay);
  const endIso = iso(vector.year, vector.eMonth, vector.eDay);
  const pr = computeMoveDateProration(startIso, endIso, vector.year);
  const probeIso = isoDateFromDayOfYear(vector.year, vector.probeDoy);
  const [, pm, pd] = probeIso.split("-").map(Number);
  const months = residentMonthsAtLeast15Days(startIso, endIso, vector.year);
  const months16 = residentMonthsMoreThan15Days(startIso, endIso, vector.year);

  let hasErrors = 0;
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
    hasErrors = Number(validation.hasErrors);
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
    hasErrors,
  };
  return actual;
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateMoveDatesRow(vector))));
}
