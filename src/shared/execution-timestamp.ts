const OFFSET_TZ = /^(?:[A-Z]{2,4})?([+-])(\d{2}):?(\d{2})$/;

function toUtcTimestamp(
  isoDay: string,
  hour: number,
  minute: number,
  second: number,
  fraction: string,
  offsetMinutes: number,
): string | undefined {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return undefined;
  const parts = isoDay.split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined || year < 100) return undefined;
  const utc = new Date(Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000);
  if (Number.isNaN(utc.getTime())) return undefined;
  return `${utc.toISOString().slice(0, 19)}${fraction}Z`;
}

function formatExecutionTimestamp(
  isoDay: string,
  hourRaw: string,
  minuteRaw: string,
  secondRaw: string | undefined,
  fractionRaw: string | undefined,
  meridiem: string | undefined,
  tzRaw: string | undefined,
): string {
  let hour = Number(hourRaw);
  const upperMeridiem = meridiem?.toUpperCase();
  if (upperMeridiem === "AM" && hour === 12) hour = 0;
  else if (upperMeridiem === "PM" && hour < 12) hour += 12;
  const second = secondRaw ?? "00";
  const fraction = fractionRaw ? fractionRaw.replace(/0+$/, "").replace(/\.$/, "") : "";
  const cleanedTz = tzRaw?.trim().replace(/\s+/g, "").toUpperCase() ?? "";
  if (cleanedTz === "Z" || cleanedTz === "UTC" || cleanedTz === "GMT") {
    const utc = toUtcTimestamp(isoDay, hour, Number(minuteRaw), Number(second), fraction, 0);
    if (utc) return utc;
  } else {
    const offsetMatch = OFFSET_TZ.exec(cleanedTz);
    if (offsetMatch) {
      const offsetHours = Number(offsetMatch[2]);
      const offsetMins = Number(offsetMatch[3]);
      if (offsetHours <= 14 && offsetMins <= 59) {
        const sign = offsetMatch[1] === "-" ? -1 : 1;
        const utc = toUtcTimestamp(isoDay, hour, Number(minuteRaw), Number(second), fraction, sign * (offsetHours * 60 + offsetMins));
        if (utc) return utc;
      }
    }
  }
  return `${isoDay}T${String(hour).padStart(2, "0")}:${minuteRaw}:${second}${fraction}${cleanedTz}`;
}

export function normalizeExecutionTimestamp(raw: string, isoDay: string): string | undefined {
  const trimmed = raw.trim();
  const isoTs =
    /^\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:[T\s;,]+)(\d{1,2}):(\d{2})(?::(\d{2}))?(\.\d+)?(?:\s*(Z|[+-]\d{2}:?\d{2}|[A-Z]{2,4}(?:\s*[+-]\d{2}:?\d{2})?))?$/i.exec(
      trimmed,
    );
  if (isoTs) return formatExecutionTimestamp(isoDay, isoTs[1] ?? "0", isoTs[2] ?? "00", isoTs[3], isoTs[4], undefined, isoTs[5]);
  const usTs =
    /^\d{1,2}[/-]\d{1,2}[/-](?:\d{2}|\d{4})[\s,;]+(\d{1,2}):(\d{2})(?::(\d{2}))?(\.\d+)?(?:\s*(AM|PM))?(?:\s*(Z|[+-]\d{2}:?\d{2}|[A-Z]{2,4}(?:\s*[+-]\d{2}:?\d{2})?))?$/i.exec(
      trimmed,
    );
  if (usTs) return formatExecutionTimestamp(isoDay, usTs[1] ?? "0", usTs[2] ?? "00", usTs[3], usTs[4], usTs[5], usTs[6]);
  const compact = /^(?:19|20)\d{2}\d{2}\d{2}[;\sT](\d{2})(\d{2})(\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(trimmed);
  if (compact)
    return formatExecutionTimestamp(isoDay, compact[1] ?? "0", compact[2] ?? "00", compact[3], compact[4], undefined, compact[5]);
  return undefined;
}

export function canonicalExecutionTimestamp(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  const isoDayMatch = /^(\d{4})-(\d{2})-(\d{2})(?=[T\s;,])/.exec(trimmed);
  if (isoDayMatch) {
    const normalized = normalizeExecutionTimestamp(trimmed, `${isoDayMatch[1]}-${isoDayMatch[2]}-${isoDayMatch[3]}`);
    if (normalized) return normalized.toLowerCase();
  }
  return trimmed.replace(/\s+/g, " ").toLowerCase();
}
