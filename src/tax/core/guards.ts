const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INHERITED_ACQUIRED_DATE = /^(?:inherited|inherit|inh)$/i;

export function isInheritedDate(value: string | undefined): boolean {
  return value !== undefined && INHERITED_ACQUIRED_DATE.test(value.trim());
}

export function isNonNullObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return isNonNullObject(value) && !Array.isArray(value);
}

export function isCalendarDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isIsoCalendarDate(text: string): boolean {
  const match = ISO_DATE.exec(text);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}
