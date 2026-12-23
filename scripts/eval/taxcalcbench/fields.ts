type ObjectData = Record<string, unknown>;

function isData(value: unknown): value is ObjectData {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function objectData(value: unknown, path: string): ObjectData {
  if (!isData(value)) throw new Error(`Expected object at ${path}`);
  return value;
}

export class Fields {
  readonly data: ObjectData;
  readonly used = new Set<string>();

  constructor(
    value: unknown,
    readonly path: string,
    readonly warnings: string[],
  ) {
    this.data = value === undefined ? {} : objectData(value, path);
  }

  raw(key: string): unknown {
    this.used.add(key);
    return this.data[key];
  }

  value(key: string): unknown {
    const raw = this.raw(key);
    if (isData(raw) && Object.hasOwn(raw, "value")) return raw.value;
    return raw;
  }

  group(key: string): Fields {
    return new Fields(this.raw(key), `${this.path}.${key}`, this.warnings);
  }

  list(key: string): Fields[] {
    const rows = this.raw(key);
    if (rows === undefined) return [];
    if (!Array.isArray(rows)) throw new Error(`Expected array at ${this.path}.${key}`);
    return rows.map((row, i) => new Fields(row, `${this.path}.${key}[${i}]`, this.warnings));
  }

  dollars(key: string): number {
    const value = this.value(key);
    if (value === undefined || value === null || value === "") return 0;
    const decimal = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
    const parts = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(decimal);
    if (!parts) throw new Error(`Invalid amount at ${this.path}.${key}`);
    const cents = Number(parts[2]) * 100 + Number(parts[3]?.padEnd(2, "0") ?? 0);
    if (!Number.isSafeInteger(cents)) throw new Error(`Unsafe amount at ${this.path}.${key}`);
    return parts[1] ? -cents : cents;
  }

  ignore(...keys: string[]): void {
    for (const key of keys) this.used.add(key);
  }

  finish(): void {
    const unused = Object.keys(this.data).filter((key) => !this.used.has(key));
    if (unused.length) this.warnings.push(`Unmapped ${this.path} fields: ${unused.sort().join(", ")}`);
  }
}
