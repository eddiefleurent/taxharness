type StateRow = { state?: string; stateTaxWithheldCents?: number; stateIncomeCents?: number };
type Report = {
  voided?: boolean | null;
  states?: StateRow[];
  state?: string;
  box8StateWithheldCents?: number;
  box15StateWithheldCents?: number;
};

export function reportedStates(row: Report): StateRow[] {
  const rows = [...(row.states ?? [])];
  const cents = row.box8StateWithheldCents ?? row.box15StateWithheldCents;
  if (!row.state && cents == null) return rows;
  const index = rows.findIndex((r) => (row.state ? r.state === row.state : r.stateTaxWithheldCents === cents));
  const unnamed = rows.findIndex((r) => !r.state && r.stateTaxWithheldCents === cents);
  if (index < 0 && row.state && unnamed >= 0) {
    rows[unnamed] = { ...rows[unnamed], state: row.state };
    return rows;
  }
  if (index >= 0) {
    const match = rows[index];
    rows[index] = { ...match, stateTaxWithheldCents: match?.stateTaxWithheldCents ?? cents };
  } else if (!rows.length || (row.state && cents != null)) {
    rows.unshift({ state: row.state, stateTaxWithheldCents: cents });
  } else if (rows[0]) {
    rows[0] = { ...rows[0], state: rows[0].state ?? row.state, stateTaxWithheldCents: rows[0].stateTaxWithheldCents ?? cents };
  }
  return rows;
}

export function withStateRows<T extends object>(row: Report, record: T) {
  const additionalStates = reportedStates(row)
    .slice(1)
    .map((r) => ({ state: r.state ?? "", withheldCents: r.stateTaxWithheldCents ?? 0, incomeCents: r.stateIncomeCents }));
  return additionalStates.length ? { ...record, additionalStates } : record;
}

export function needsStateReview(row: Report): boolean {
  const rows = reportedStates(row);
  const cents = row.box8StateWithheldCents ?? row.box15StateWithheldCents;
  return rows.length > 1 || rows.some((r) => (row.state && row.state !== r.state) || (cents != null && cents !== r.stateTaxWithheldCents));
}
