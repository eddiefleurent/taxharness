export interface Correction {
  household: string;
  xpath: string;
  published: number;
  corrected: number;
  category: string;
}

export type CorrectionIndex = ReadonlyMap<string, ReadonlyMap<string, Correction>>;

export function parseCsv(csv: string): string[][] {
  const source = csv.replace(/^\uFEFF/, "");
  if (!source) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\n|$)/y;
  let position = 0;
  while (true) {
    field.lastIndex = position;
    const match = field.exec(source);
    if (!match) throw new Error(`Invalid CSV at offset ${position}`);
    position = field.lastIndex;
    row.push(match[1]?.replaceAll('""', '"') ?? match[2] ?? "");
    if (match[3] !== ",") {
      rows.push(row);
      row = [];
      if (position === source.length) return rows;
    }
  }
}

export function integerDollars(value: string): number {
  const decimal = value.trim();
  const dollars = Number(decimal);
  if (!/^[+-]?\d+(?:\.0+)?$/.test(decimal) || !Number.isSafeInteger(dollars)) {
    throw new Error("Expected an integer-dollar value");
  }
  return dollars;
}

export function indexCorrections(csv: string): CorrectionIndex {
  const [header, ...rows] = parseCsv(csv);
  const columns = ["household", "xpath", "published", "corrected", "category"] as const;
  if (!header || new Set(header).size !== header.length || columns.some((name) => !header.includes(name))) {
    throw new Error("Invalid correction ledger header");
  }
  const result = new Map<string, Map<string, Correction>>();
  for (const [index, row] of rows.entries()) {
    if (row.length !== header.length) throw new Error(`Invalid correction ledger row ${index + 2}`);
    const get = (name: (typeof columns)[number]) => row[header.indexOf(name)] ?? "";
    const household = get("household");
    const xpath = get("xpath");
    const category = get("category");
    if (!household || !xpath.startsWith("/") || !category) throw new Error(`Invalid correction ledger row ${index + 2}`);
    const corrections = result.get(household) ?? new Map<string, Correction>();
    if (corrections.has(xpath)) throw new Error(`Duplicate correction for ${household} ${xpath}`);
    corrections.set(xpath, {
      household,
      xpath,
      category,
      published: integerDollars(get("published")),
      corrected: integerDollars(get("corrected")),
    });
    result.set(household, corrections);
  }
  return result;
}

export function applyCorrections(household: string, published: ReadonlyMap<string, number>, index: CorrectionIndex): Map<string, number> {
  const corrected = new Map(published);
  for (const [xpath, correction] of index.get(household) ?? []) {
    const actual = published.get(xpath);
    if (actual === undefined && correction.published === 0) {
      corrected.set(xpath, correction.corrected);
      continue;
    }
    if (actual !== correction.published) {
      throw new Error(
        `Published value mismatch for ${household} ${xpath}. Ledger expects ${correction.published}, XML has ${actual ?? "no value"}`,
      );
    }
    corrected.set(xpath, correction.corrected);
  }
  return corrected;
}
