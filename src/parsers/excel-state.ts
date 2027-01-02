import { normalizeBoxPrefix } from "./excel-cell.js";

export interface IncomeStateEntry {
  code: string;
  slot: 1 | 2 | undefined;
  seq: number;
  rowIndex: number;
}

export interface IncomeWithheldEntry {
  cents: number | null;
  slot: 1 | 2 | undefined;
  seq: number;
  rowIndex: number;
}

interface ResolvedStateWithholding {
  state: string | undefined;
  withheldCents: number | undefined;
  additionalStates: Array<{ state: string; withheldCents: number }>;
  usedWithholdingStateWithoutIssuer: boolean;
  extraWithheldRows: number[];
  multipleStates: boolean;
}

const EXPLICIT_SLOT_RE = /(?:\bstate(?:\s+code)?|\bwithheld)\s*([12])(?=$|\s|[:.)])|\(\s*([12])\s*\)/i;
const MALFORMED_MONEY_RE = /^(?:\(\s*)?[+-]?\$\s*\d|\d+\.\d{3,}|\d+,\d{1,2}(?:[.,]|$)|\d+\.\d*\./;

export function isMalformedMoneyText(raw: string): boolean {
  return MALFORMED_MONEY_RE.test(raw.trim());
}

export function extractStateSlot(label: string): 1 | 2 | undefined {
  const match = EXPLICIT_SLOT_RE.exec(normalizeBoxPrefix(label));
  const digit = match?.[1] ?? match?.[2];
  return digit === "1" ? 1 : digit === "2" ? 2 : undefined;
}

function pairByExplicitSlot(
  states: readonly IncomeStateEntry[],
  withheld: readonly IncomeWithheldEntry[],
): Array<{ code: string; cents: number | undefined }> | undefined {
  const stateSlots = new Set<number>();
  for (const s of states) {
    if (s.slot === undefined || stateSlots.has(s.slot)) return undefined;
    stateSlots.add(s.slot);
  }
  const withheldBySlot = new Map<number, number | undefined>();
  for (const w of withheld) {
    if (w.slot === undefined) return undefined;
    if (!stateSlots.has(w.slot)) return undefined;
    if (withheldBySlot.has(w.slot)) return undefined;
    withheldBySlot.set(w.slot, w.cents === null ? undefined : Math.abs(w.cents));
  }
  return states.map((s) => ({ code: s.code, cents: s.slot !== undefined ? withheldBySlot.get(s.slot) : undefined }));
}

function pairByInterleavedOrder(
  states: readonly IncomeStateEntry[],
  withheld: readonly IncomeWithheldEntry[],
): Array<{ code: string; cents: number | undefined }> | undefined {
  if (withheld.some((w) => w.seq < (states[0]?.seq ?? 0))) return undefined;
  const paired: Array<{ code: string; cents: number | undefined }> = states.map((s) => ({ code: s.code, cents: undefined }));
  const filled = new Set<number>();
  for (const w of withheld) {
    let owner = -1;
    for (let i = 0; i < states.length; i++) {
      if ((states[i]?.seq ?? Infinity) < w.seq) owner = i;
    }
    const target = paired[owner];
    if (owner < 0 || filled.has(owner) || !target) return undefined;
    filled.add(owner);
    target.cents = w.cents === null ? undefined : Math.abs(w.cents);
  }
  for (let i = 0; i < states.length - 1; i++) {
    if (!filled.has(i)) return undefined;
  }
  return paired;
}

function pairByParallelOrder(
  states: readonly IncomeStateEntry[],
  withheld: readonly IncomeWithheldEntry[],
): Array<{ code: string; cents: number | undefined }> | undefined {
  if (states.length !== withheld.length) return undefined;
  if (states.some((s) => s.slot !== undefined) || withheld.some((w) => w.slot !== undefined)) return undefined;
  return states.map((s, i) => {
    const w = withheld[i];
    return { code: s.code, cents: w === undefined || w.cents === null ? undefined : Math.abs(w.cents) };
  });
}

function extraWithheldRowIndices(withheld: readonly IncomeWithheldEntry[], skipFirstNonNull: boolean): number[] {
  const extras: number[] = [];
  let sawFirst = !skipFirstNonNull;
  for (const w of withheld) {
    if (w.cents === null) continue;
    if (!sawFirst) {
      sawFirst = true;
      continue;
    }
    if (w.cents !== 0) extras.push(w.rowIndex);
  }
  return extras;
}

function positiveAdditionalStates(
  entries: readonly { code: string; cents: number | undefined }[],
): Array<{ state: string; withheldCents: number }> {
  const rows: Array<{ state: string; withheldCents: number }> = [];
  for (const p of entries) {
    if (p.cents !== undefined && p.cents > 0) rows.push({ state: p.code, withheldCents: p.cents });
  }
  return rows;
}

function applySuppressPrimary(
  paired: readonly { code: string; cents: number | undefined }[],
  suppressPrimaryState: boolean,
): Pick<ResolvedStateWithholding, "state" | "withheldCents" | "additionalStates" | "usedWithholdingStateWithoutIssuer"> {
  if (suppressPrimaryState) {
    return {
      state: undefined,
      withheldCents: undefined,
      additionalStates: positiveAdditionalStates(paired),
      usedWithholdingStateWithoutIssuer: true,
    };
  }
  const primary = paired[0];
  if (!primary) {
    return { state: undefined, withheldCents: undefined, additionalStates: [], usedWithholdingStateWithoutIssuer: false };
  }
  return {
    state: primary.code,
    withheldCents: primary.cents,
    additionalStates: positiveAdditionalStates(paired.slice(1)),
    usedWithholdingStateWithoutIssuer: false,
  };
}

export function resolveStateAndWithholding(
  states: readonly IncomeStateEntry[],
  withheld: readonly IncomeWithheldEntry[],
  suppressPrimaryState: boolean,
): ResolvedStateWithholding {
  const nonNullWithheld = withheld.filter((w): w is IncomeWithheldEntry & { cents: number } => w.cents !== null);
  const firstState = states[0];
  if (!firstState) {
    const first = nonNullWithheld[0];
    return {
      state: undefined,
      withheldCents: first ? Math.abs(first.cents) : undefined,
      additionalStates: [],
      usedWithholdingStateWithoutIssuer: false,
      extraWithheldRows: extraWithheldRowIndices(withheld, true),
      multipleStates: false,
    };
  }
  const distinctCodes = new Set(states.map((s) => s.code));
  if (distinctCodes.size === 1) {
    const code = firstState.code;
    const first = nonNullWithheld[0];
    const amount = first ? Math.abs(first.cents) : undefined;
    return {
      ...applySuppressPrimary([{ code, cents: amount }], suppressPrimaryState),
      extraWithheldRows: extraWithheldRowIndices(withheld, true),
      multipleStates: false,
    };
  }
  const firstNonZero = nonNullWithheld.find((w) => w.cents !== 0);
  if (!firstNonZero) {
    const zeroAmount = nonNullWithheld.length > 0 ? 0 : undefined;
    return {
      ...applySuppressPrimary([{ code: firstState.code, cents: zeroAmount }], suppressPrimaryState),
      extraWithheldRows: [],
      multipleStates: true,
    };
  }
  const paired = pairByExplicitSlot(states, withheld) ?? pairByInterleavedOrder(states, withheld) ?? pairByParallelOrder(states, withheld);
  if (paired) {
    return { ...applySuppressPrimary(paired, suppressPrimaryState), extraWithheldRows: [], multipleStates: true };
  }
  return {
    state: undefined,
    withheldCents: Math.abs(firstNonZero.cents),
    additionalStates: [],
    usedWithholdingStateWithoutIssuer: false,
    extraWithheldRows: nonNullWithheld.filter((w) => w !== firstNonZero && w.cents !== 0).map((w) => w.rowIndex),
    multipleStates: true,
  };
}
