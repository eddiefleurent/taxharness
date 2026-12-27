import type { z } from "zod";

export interface Rng {
  next(): number;
  int(limit: number): number;
  pick<T>(items: readonly T[]): T;
}

export function hashText(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

export function createRng(seed: number): Rng {
  let state = Math.imul(seed ^ 0x9e3779b9, 2654435761) >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (limit: number): number => Math.floor(next() * limit);
  return {
    next,
    int,
    pick: <T>(items: readonly T[]): T => {
      if (items.length === 0) throw new Error("cannot pick from an empty list");
      const item: T = Reflect.get(items, int(items.length));
      return item;
    },
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Holder = Record<string | number, unknown>;

function holderOf(value: object): Holder {
  const holder: Holder = Object(value);
  return holder;
}

interface Leaf {
  readonly path: string;
  readonly holder: Holder;
  readonly key: string | number;
}

function leavesOf(value: unknown, path = "", out: Leaf[] = []): Leaf[] {
  if (typeof value !== "object" || value === null) return out;
  const entries: [string | number, unknown][] = Array.isArray(value) ? value.map((item, i) => [i, item]) : Object.entries(value);
  for (const [key, child] of entries) {
    const childPath = Array.isArray(value) ? `${path}[]` : `${path}.${key}`;
    out.push({ path: childPath, holder: holderOf(value), key });
    leavesOf(child, childPath, out);
  }
  return out;
}

const NUDGES = [1, -1, 50, -50, 99, 100, -100, 5_000, -5_000] as const;
const MAX_POOL = 2_000;

function movesBy(value: number, gap: number): number[] {
  return [value - gap, value + gap].flatMap((next) => [next - 1, next, next + 1]).filter((next) => Number.isSafeInteger(next));
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const MOST_DAYS = 40_000;

function datesBy(value: string, gap: number): string[] {
  const start = Date.parse(value);
  if (Number.isNaN(start)) return [];
  const byDays = Math.abs(gap) > MOST_DAYS ? [] : movesBy(0, gap).map((days) => new Date(start + days * DAY_MS).toISOString().slice(0, 10));
  const byKey = movesBy(Number(value.replaceAll("-", "")), gap).map((key) => String(key).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"));
  return [...byDays, ...byKey].filter((date) => DATE_RE.test(date) && !Number.isNaN(Date.parse(date)));
}

function movesOf(value: unknown, gap: number): (number | string)[] {
  if (typeof value === "number") return Number.isInteger(value) ? movesBy(value, gap) : [];
  return typeof value === "string" && DATE_RE.test(value) ? datesBy(value, gap) : [];
}

interface NumberRange {
  min: number;
  max: number;
  whole: boolean;
}

interface FieldPools {
  objects: number;
  readonly fields: Map<string, unknown[]>;
}

function recordsOf(value: unknown): { path: string; record: Record<string, unknown> }[] {
  const nested = leavesOf(value).map((leaf) => ({ path: leaf.path, record: leaf.holder[leaf.key] }));
  return [{ path: "", record: value }, ...nested].flatMap(({ path, record }) => (isRecord(record) ? [{ path, record }] : []));
}

export class RowDomain {
  private readonly records = new Map<string, FieldPools>();
  private readonly pools = new Map<string, unknown[]>();
  private readonly ranges = new Map<string, NumberRange>();

  static kindOf(row: unknown): string {
    return isRecord(row) && typeof row.kind === "string" ? row.kind : "";
  }

  static shapeOf(row: unknown): string {
    return isRecord(row) ? `${RowDomain.kindOf(row)}|${Object.keys(row).sort().join(",")}` : typeof row;
  }

  constructor(
    rows: readonly unknown[],
    private readonly fixedNumbers: ReadonlySet<string>,
  ) {
    for (const row of rows) {
      const shape = RowDomain.shapeOf(row);
      for (const { path, record } of recordsOf(row)) {
        const key = `${RowDomain.kindOf(row)}|${path}`;
        const seen = this.records.get(key) ?? { objects: 0, fields: new Map<string, unknown[]>() };
        seen.objects += 1;
        for (const [name, value] of Object.entries(record)) {
          const values = seen.fields.get(name);
          if (values === undefined) seen.fields.set(name, [value]);
          else values.push(value);
        }
        this.records.set(key, seen);
      }
      for (const leaf of leavesOf(row)) {
        const key = `${shape}|${leaf.path}`;
        const value = leaf.holder[leaf.key];
        const pool = this.pools.get(key);
        if (pool === undefined) this.pools.set(key, [value]);
        else if (pool.length < MAX_POOL) pool.push(value);
        if (typeof value !== "number") continue;
        const range = this.ranges.get(key) ?? { min: value, max: value, whole: true };
        range.min = Math.min(range.min, value);
        range.max = Math.max(range.max, value);
        range.whole &&= Number.isInteger(value);
        this.ranges.set(key, range);
      }
    }
  }

  private number(rng: Rng, key: string, value: number, numbers: readonly number[]): unknown {
    const pool = this.pools.get(key) ?? [value];
    const range = this.ranges.get(key);
    const choice = rng.int(10);
    if (range === undefined || choice < 4 || !range.whole || range.max - range.min < 200) return rng.pick(pool);
    const raw =
      choice < 6 ? rng.pick(numbers) : choice < 8 ? value + rng.pick(NUDGES) : choice === 8 ? rng.pick([0, 1]) : rng.pick(numbers) + rng.pick(NUDGES);
    return Math.min(range.max, Math.max(Math.min(range.min, 0), Math.trunc(raw)));
  }

  aim(rng: Rng, row: unknown, gap: number): unknown {
    const copy: unknown = structuredClone(row);
    const shape = RowDomain.shapeOf(row);
    const moves = leavesOf(copy).flatMap((leaf) => {
      const value = leaf.holder[leaf.key];
      const key = `${shape}|${leaf.path}`;
      const range = this.ranges.get(key);
      const free = range?.whole === true && !this.fixedNumbers.has(String(leaf.key));
      const fits = (next: number | string): boolean => typeof next === "string" || (free && next >= Math.min(range.min, 0) && next <= range.max);
      const nexts = movesOf(value, gap).filter(fits);
      return nexts.length === 0 ? [] : [{ leaf, nexts }];
    });
    if (moves.length === 0) return copy;
    const { leaf, nexts } = rng.pick(moves);
    leaf.holder[leaf.key] = rng.pick(nexts);
    return copy;
  }

  private swapOptionalField(rng: Rng, kind: string, copy: unknown): void {
    const options = recordsOf(copy).flatMap(({ path, record }) => {
      const seen = this.records.get(`${kind}|${path}`);
      if (seen === undefined) return [];
      return [...seen.fields].filter(([, values]) => values.length < seen.objects).map(([name, values]) => ({ record, name, values }));
    });
    if (options.length === 0) return;
    const { record, name, values } = rng.pick(options);
    if (Object.hasOwn(record, name)) delete record[name];
    else record[name] = structuredClone(rng.pick(values));
  }

  vary(rng: Rng, row: unknown): unknown {
    const copy: unknown = structuredClone(row);
    const shape = RowDomain.shapeOf(row);
    const changes = 1 + rng.int(3);
    if (rng.int(3) === 0) this.swapOptionalField(rng, RowDomain.kindOf(row), copy);
    for (let i = 0; i < changes; i++) {
      const leaves = leavesOf(copy);
      if (leaves.length === 0) return copy;
      const leaf = rng.pick(leaves);
      const key = `${shape}|${leaf.path}`;
      const value = leaf.holder[leaf.key];
      if (typeof value === "number") {
        const numbers = leaves.map((l) => l.holder[l.key]).filter((v): v is number => typeof v === "number");
        leaf.holder[leaf.key] = this.number(rng, key, value, numbers);
      } else {
        leaf.holder[leaf.key] = structuredClone(rng.pick(this.pools.get(key) ?? [value]));
      }
    }
    return copy;
  }
}

interface ZodDef {
  readonly type: string;
  readonly innerType?: z.ZodType;
  readonly in?: z.ZodType;
  readonly element?: z.ZodType;
  readonly keyType?: z.ZodType;
  readonly valueType?: z.ZodType;
  readonly shape?: Record<string, z.ZodType>;
  readonly items?: readonly z.ZodType[];
  readonly options?: readonly z.ZodType[];
  readonly entries?: Record<string, unknown>;
  readonly values?: readonly unknown[];
  readonly getter?: () => z.ZodType;
  readonly format?: string;
  readonly checks?: readonly { readonly _zod: { readonly def: ZodLimit } }[];
}

interface ZodLimit {
  readonly check?: string;
  readonly value?: unknown;
  readonly inclusive?: boolean;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly length?: number;
  readonly format?: string;
}

interface Limits {
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly whole: boolean;
}

function defOf(schema: z.ZodType): ZodDef {
  const def: ZodDef = Reflect.get(schema._zod, "def");
  return def;
}

const EXCLUSIVE_STEP = 0.0001;

function limitsOf(schema: z.ZodType): Limits {
  const def = defOf(schema);
  let min: number | undefined;
  let max: number | undefined;
  let whole = def.format?.includes("int") === true;
  for (const check of def.checks ?? []) {
    const limit = check._zod.def;
    const value = typeof limit.value === "number" ? limit.value : undefined;
    const step = limit.inclusive === false ? EXCLUSIVE_STEP : 0;
    const low = limit.check === "greater_than" && value !== undefined ? value + step : (limit.minimum ?? limit.length);
    const high = limit.check === "less_than" && value !== undefined ? value - step : (limit.maximum ?? limit.length);
    if (low !== undefined) min = Math.max(min ?? low, low);
    if (high !== undefined) max = Math.min(max ?? high, high);
    whole ||= limit.format?.includes("int") === true;
  }
  return { min, max, whole };
}

function need<T>(value: T | undefined, type: string): T {
  if (value === undefined) throw new Error(`claim inputs: schema type ${type} has an unexpected shape`);
  return value;
}

const OPTIONAL_TYPES: ReadonlySet<string> = new Set(["optional", "default", "prefault"]);
const PASS_THROUGH_TYPES: ReadonlySet<string> = new Set(["readonly", "catch", "nonoptional", "nullable"]);

export function coreSchema(schema: z.ZodType): z.ZodType {
  let current = schema;
  for (;;) {
    const def = defOf(current);
    if (OPTIONAL_TYPES.has(def.type) || PASS_THROUGH_TYPES.has(def.type)) current = need(def.innerType, def.type);
    else if (def.type === "pipe") current = need(def.in, def.type);
    else if (def.type === "lazy") current = need(def.getter, def.type)();
    else return current;
  }
}

export function fixedNumberFields(schema: z.ZodType, found = new Set<string>(), seen = new Set<z.ZodType>()): Set<string> {
  const core = coreSchema(schema);
  if (seen.has(core)) return found;
  seen.add(core);
  const { shape = {}, element, options = [], items = [], valueType } = defOf(core);
  const inner = [element, valueType, ...options, ...items].filter((item) => item !== undefined);
  for (const [name, field] of Object.entries(shape)) {
    const { type, values = [], options: choices = [] } = defOf(coreSchema(field));
    const literals = type === "union" ? choices.flatMap((choice) => defOf(coreSchema(choice)).values ?? [undefined]) : values;
    if (literals.length > 0 && literals.every((value) => typeof value === "number")) found.add(name);
    inner.push(field);
  }
  for (const item of inner) fixedNumberFields(item, found, seen);
  return found;
}

const CENT_AMOUNTS = [
  0, 1, 99, 100, 101, 5_000, 10_000, 50_000, 100_000, 250_000, 400_000, 700_000, 1_000_000, 2_000_000, 4_000_000, 7_500_000, 10_000_000, 15_000_000,
  20_000_000, 40_000_000, 100_000_000, 1_000_000_000,
] as const;
const CENT_SCALES = [200, 100_000, 5_000_000, 30_000_000] as const;
const YEARS = [2025, 2025, 2024, 2024, 2023, 2026, 2022, 2020, 2015, 2009] as const;
const WORDS = ["a", "b", "c", "A", "X", "AAPL", "BTC", "lot-1", "lot-2", "w-1", "11111", "22222"] as const;
const FULL_ARRAY = 3;
const REPAIRS = 12;
const GENTLE_REPAIRS = 7;

export class ReturnInputs {
  private readonly fixedNumbers: ReadonlySet<string>;

  constructor(
    readonly schema: z.ZodType,
    private readonly thresholds: readonly number[],
  ) {
    this.fixedNumbers = fixedNumberFields(schema);
  }

  private number(schema: z.ZodType, rng: Rng): number {
    const limits = limitsOf(schema);
    const { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER, whole } = limits;
    if (max - min <= 5_000) return whole ? min + rng.int(max - min + 1) : min + rng.next() * (max - min);
    const choice = rng.int(10);
    let value = rng.int(rng.pick(CENT_SCALES));
    if (choice < 2) value = 0;
    else if (choice < 5) value = rng.pick(CENT_AMOUNTS);
    else if (choice < 7 && this.thresholds.length > 0) value = rng.pick(this.thresholds) + rng.int(3) - 1;
    else if (choice === 9) value = Math.round(value / 100) * 100;
    if (min < 0 && rng.int(4) === 0) value = -value;
    return Math.min(max, Math.max(min, value));
  }

  private text(schema: z.ZodType, rng: Rng): string | undefined {
    const pad = (value: number): string => String(value).padStart(2, "0");
    for (let attempt = 0; attempt < 6; attempt++) {
      const month = pad(1 + rng.int(12));
      const day = pad(1 + rng.int(28));
      const words = [
        rng.pick(WORDS),
        `${rng.pick(YEARS)}-${month}-${day}`,
        `${month}/${day}/${rng.pick(YEARS)}`,
        String(2022 + rng.int(5)),
        `${pad(rng.int(100))}-${1_000_000 + rng.int(9)}`,
        String(100_000_000 + rng.int(5)),
        String(rng.int(10)),
        rng.pick(["CA", "NY", "TX"]),
        rng.pick(["W", "D", "5", "1.5", "0.05"]),
      ];
      const first = rng.int(2);
      for (const word of [need(words[first], "string"), ...words]) if (schema.safeParse(word).success) return word;
    }
    return undefined;
  }

  generate(schema: z.ZodType, rng: Rng, share: number): unknown {
    const def = defOf(schema);
    if (OPTIONAL_TYPES.has(def.type)) return rng.next() < share ? this.generate(need(def.innerType, def.type), rng, share) : undefined;
    if (def.type === "nullable" && rng.int(5) === 0) return null;
    if (PASS_THROUGH_TYPES.has(def.type)) return this.generate(need(def.innerType, def.type), rng, share);
    if (def.type === "pipe") return this.generate(need(def.in, def.type), rng, share);
    if (def.type === "lazy") return this.generate(need(def.getter, def.type)(), rng, share);
    if (def.type === "boolean") return rng.int(2) === 1;
    if (def.type === "enum") return rng.pick(Object.values(need(def.entries, def.type)));
    if (def.type === "literal") return rng.pick(need(def.values, def.type));
    if (def.type === "union") return this.generate(rng.pick(need(def.options, def.type)), rng, share);
    if (def.type === "number") return this.number(schema, rng);
    if (def.type === "string") return this.text(schema, rng);
    if (def.type === "tuple") return need(def.items, def.type).map((item) => this.generate(item, rng, share));
    if (def.type === "array") {
      const { min = 0, max = 99 } = limitsOf(schema);
      const length = Math.min(max, Math.max(min, 1 + rng.int(rng.int(3) === 0 ? 4 : 2)));
      const items = Array.from({ length }, () => this.generate(need(def.element, def.type), rng, share));
      return items.filter((item) => item !== undefined);
    }
    if (def.type === "record") {
      const key = this.generate(need(def.keyType, def.type), rng, 1);
      return typeof key === "string" ? { [key]: this.generate(need(def.valueType, def.type), rng, share) } : {};
    }
    if (def.type !== "object") return undefined;
    const out: Record<string, unknown> = {};
    const nested = schema === coreSchema(this.schema) ? share : Math.max(share, 0.35);
    for (const [key, field] of Object.entries(need(def.shape, def.type))) {
      const value = this.generateField(field, rng, share, nested);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  private generateField(field: z.ZodType, rng: Rng, own: number, nested: number): unknown {
    if (!OPTIONAL_TYPES.has(defOf(field).type)) return this.generate(field, rng, nested);
    return rng.next() < Math.max(own, nested) ? this.generate(coreSchema(field), rng, Math.max(nested, 0.35)) : undefined;
  }

  fresh(rng: Rng): unknown {
    return this.repair(this.generate(coreSchema(this.schema), rng, rng.pick([0.02, 0.05, 0.1])), rng);
  }

  private repair(input: unknown, rng: Rng): unknown {
    if (!isRecord(input)) return input;
    for (let attempt = 0; attempt < REPAIRS; attempt++) {
      const { carryoverLedger, taxYear } = input;
      if (isRecord(carryoverLedger) && typeof taxYear === "number") carryoverLedger.sourceYear = taxYear - 1;
      const result = this.schema.safeParse(input);
      if (result.success) return input;
      const fields = new Set(result.error.issues.map((issue) => issue.path[0]));
      for (const { path } of result.error.issues) {
        const [field] = path;
        if (!fields.delete(field)) continue;
        if (typeof field !== "string" || !this.regenerate(input, path, rng, attempt)) delete input[String(field ?? rng.pick(Object.keys(input)))];
      }
    }
    return input;
  }

  private regenerate(input: Holder, path: readonly PropertyKey[], rng: Rng, attempt: number): boolean {
    const field = String(path[0]);
    if (attempt >= GENTLE_REPAIRS) return false;
    const depth = 1 + rng.int(path.length);
    const holders: unknown[] = [input];
    for (const key of path.slice(0, -1)) {
      const holder = holders.at(-1);
      holders.push(typeof holder === "object" && holder !== null ? Reflect.get(holder, key) : undefined);
    }
    const near = new Set(holders.slice(depth - 1).filter((holder) => holder !== undefined && holder !== input));
    const slots = this.slots({ [field]: input[field] }, this.schema);
    const candidates = slots.filter((slot) => near.has(slot.holder));
    if (candidates.length === 0) {
      const schema = need(defOf(coreSchema(this.schema)).shape, "object")[field];
      if (schema === undefined) return false;
      input[field] = this.generate(coreSchema(schema), rng, 0.4);
      return true;
    }
    const slot = rng.pick(candidates);
    const value = this.generate(slot.schema, rng, 0.4);
    if (value === undefined && !Array.isArray(slot.holder)) delete slot.holder[slot.key];
    else if (value !== undefined) slot.holder[slot.key] = value;
    return true;
  }

  private slots(value: unknown, schema: z.ZodType, out: { holder: Holder; key: string | number; schema: z.ZodType }[] = []) {
    const core = coreSchema(schema);
    const def = defOf(core);
    if (typeof value !== "object" || value === null) return out;
    if (def.type === "object" && isRecord(value)) {
      for (const [key, field] of Object.entries(need(def.shape, def.type))) {
        out.push({ holder: value, key, schema: field });
        if (value[key] !== undefined) this.slots(value[key], field, out);
      }
    } else if (def.type === "array" && Array.isArray(value)) {
      const element = need(def.element, def.type);
      value.forEach((item: unknown, key) => {
        out.push({ holder: holderOf(value), key, schema: element });
        this.slots(item, element, out);
      });
    } else if (def.type === "union") {
      const match = need(def.options, def.type).find((option) => option.safeParse(value).success);
      if (match !== undefined) this.slots(value, match, out);
    }
    return out;
  }

  aim(rng: Rng, input: unknown, gap: number): unknown {
    const copy: unknown = structuredClone(input);
    const moves = leavesOf(copy).flatMap(({ holder, key }) => {
      const nexts = this.fixedNumbers.has(String(key)) ? [] : movesOf(holder[key], gap);
      return nexts.length === 0 ? [] : [{ holder, key, nexts }];
    });
    if (moves.length === 0) return copy;
    const { holder, key, nexts } = rng.pick(moves);
    holder[key] = rng.pick(nexts);
    return this.repair(copy, rng);
  }

  vary(rng: Rng, input: unknown): unknown {
    const copy: unknown = structuredClone(input);
    const changes = 1 + rng.int(4);
    for (let i = 0; i < changes; i++) {
      const slots = this.slots(copy, this.schema);
      const present = slots.filter((slot) => slot.holder[slot.key] !== undefined);
      if (slots.length === 0 || present.length === 0) return copy;
      const slot = rng.pick(rng.int(2) === 0 ? present : slots);
      const value = slot.holder[slot.key];
      const replacement = this.generate(coreSchema(slot.schema), rng, 0.4);
      if (typeof value === "number" && rng.int(3) > 0) {
        const numbers = present.map((s) => s.holder[s.key]).filter((v): v is number => typeof v === "number");
        const choice = rng.int(5);
        const next = choice === 0 ? rng.pick(numbers) : choice === 1 ? value + rng.pick(NUDGES) : choice === 2 ? 0 : replacement;
        slot.holder[slot.key] = typeof next === "number" ? next : value;
      } else if (Array.isArray(value) && rng.int(FULL_ARRAY) === 0) {
        if (value.length > 0 && rng.int(2) === 0) value.push(structuredClone(rng.pick(value)));
        else value.pop();
      } else if (value !== undefined && !Array.isArray(slot.holder) && rng.int(6) === 0) {
        delete slot.holder[slot.key];
      } else if (replacement !== undefined) {
        slot.holder[slot.key] = replacement;
      }
    }
    return this.repair(copy, rng);
  }
}
