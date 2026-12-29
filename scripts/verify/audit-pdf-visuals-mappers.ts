import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
  AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
  CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
  OFFICIAL_IRS_FORM_TEMPLATE_KEYS,
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
  PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
} from "../../src/export/acroform-manifest.js";
import type { RadioFieldValue } from "../../src/export/field-format.js";
import type { VisualDefect } from "./audit-pdf-visuals-checks.js";
import {
  buildInlineProbeFixtures,
  buildStateProbeFixtures,
  probeInlineMapperFunction,
  probeSelectionHelperFunction,
  probeStateFieldMapperFunction,
} from "./audit-pdf-visuals-inline-mappers.js";

export interface SharedFieldEntry {
  template: string;
  logicalKey: string;
  fieldName: string;
  value: string;
}

export interface SharedFieldGroup {
  template: string;
  fieldName: string;
  logicalKeys: string[];
  values: string[];
}

export function findSharedFieldGroups(entries: readonly SharedFieldEntry[]): SharedFieldGroup[] {
  const byKey = new Map<string, SharedFieldGroup>();
  for (const entry of entries) {
    const key = `${entry.template}\u0000${entry.fieldName}`;
    const group = byKey.get(key) ?? { template: entry.template, fieldName: entry.fieldName, logicalKeys: [], values: [] };
    if (!group.logicalKeys.includes(entry.logicalKey)) group.logicalKeys.push(entry.logicalKey);
    if (!group.values.includes(entry.value)) group.values.push(entry.value);
    byKey.set(key, group);
  }
  return [...byKey.values()].filter((group) => group.logicalKeys.length > 1);
}

export const GUARDED_SHARED_FIELD_COLLISIONS: ReadonlyArray<{ template: string; fieldName: string; reason: string }> = [
  {
    template: "nj_1040",
    fieldName: "undefined_114",
    reason:
      "split into undefined_114_line40 and undefined_114_line55 before fill; fail-closed worksheet fallback if widget geometry changes",
  },
  {
    template: "f1040sc",
    fieldName: "topmostSubform[0].Page2[0].PartVTable[0].Item1[0].f2_15[0]",
    reason: "SCHEDULE_C_FIELDS.partVItem1Desc is SCHEDULE_C_PART_V_ROWS[0].desc by construction; only the rows path writes it",
  },
  {
    template: "f1040sc",
    fieldName: "topmostSubform[0].Page2[0].PartVTable[0].Item1[0].f2_16[0]",
    reason: "SCHEDULE_C_FIELDS.partVItem1Amount is SCHEDULE_C_PART_V_ROWS[0].amount by construction; only the rows path writes it",
  },
];

export function isGuardedSharedFieldCollision(group: SharedFieldGroup): boolean {
  return GUARDED_SHARED_FIELD_COLLISIONS.some((item) => item.template === group.template && item.fieldName === group.fieldName);
}

export function detectSharedFieldCollisions(entries: readonly SharedFieldEntry[]): VisualDefect[] {
  return findSharedFieldGroups(entries)
    .filter((group) => group.values.length > 1)
    .map((group): VisualDefect => {
      const guarded = isGuardedSharedFieldCollision(group);
      return {
        template: group.template,
        page: -1,
        fieldName: group.fieldName,
        kind: "shared_field_collision",
        severity: guarded ? "warning" : "fatal",
        mapped: true,
        detail: guarded
          ? `logical keys ${group.logicalKeys.join(", ")} share one AcroForm field; guarded: ${GUARDED_SHARED_FIELD_COLLISIONS.find((i) => i.template === group.template && i.fieldName === group.fieldName)?.reason}`
          : `logical keys ${group.logicalKeys.join(", ")} write conflicting values ${group.values.join(", ")} to the same AcroForm field`,
      };
    });
}

const ALL_TEMPLATE_KEYS: readonly string[] = [
  ...OFFICIAL_IRS_FORM_TEMPLATE_KEYS,
  ...PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
  ...AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
  ...OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
  ...CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
  ...AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
];

const STRIPPED_TO_KEY = new Map<string, string>(ALL_TEMPLATE_KEYS.map((key) => [key.replace(/[^a-z0-9]/gi, "").toLowerCase(), key]));
const STRIPPED_KEYS_SORTED = [...STRIPPED_TO_KEY.keys()].sort((a, b) => b.length - a.length);

const NON_MAPPER_FILES = new Set(
  [
    "index.ts acroform-manifest.ts acroform-packet-federal-sources.ts acroform-packet-lazy-sources.ts",
    "acroform-packet-sources.ts acroform-packet-state-sources.ts nj-1040-widget-split.ts",
    "acroform-packet-residency-sources.ts acroform-packet-residency-sources-extra.ts acroform-packet-source-kit.ts pdf-acroform-structure.ts pdf-raw-lex.ts pdf-raw-objects.ts pdf-raw-strings.ts",
    "irs-field-maps.ts filing-plan-attachments.ts filing-plan-state-amendments.ts state-amendment-packet.ts",
    "state-amendment-line-sums.ts state-amendment-verify.ts state-amendment-worksheet-pdf.ts state-pdf-plan.ts supporting-forms.ts state-acroform-registry.ts",
    "state-reconcile-descriptors.ts state-reconcile-descriptors-a.ts state-reconcile-descriptors-b.ts state-reconcile-additions.ts",
    "state-reconcile-descriptors-c.ts state-reconcile-descriptors-d.ts state-reconcile-ostc.ts state-reconcile-selections.ts state-reconcile-arithmetic.ts va-760-reconcile.ts readiness-matrix-2026.ts",
  ].flatMap((line) => line.split(" ")),
);

function haystacks(file: string, exportName: string): string[] {
  const strip = (value: string): string => value.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const camel = exportName.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  const variants = [
    exportName,
    exportName.replace(/^form/i, "f"),
    exportName.replace(/^map/i, ""),
    exportName.replace(/^form/i, "f").replace(/fields?$/i, ""),
    camel.replace(/\bform\b/gi, "f"),
    camel.replace(/\bmap\b/gi, ""),
  ];
  return [strip(`${file} ${exportName}`), ...variants.map(strip), strip(file)];
}

const TEMPLATE_KEY_ALIASES: Readonly<Record<string, string>> = {
  wi1npr: "wi_form1npr",
  ncschedulepn: "nc_d400_pn",
  alform40: "al_40",
  ar1000f: "ar_ar1000f",
};

export function inferTemplateKey(file: string, exportName: string): string {
  const stacks = haystacks(file, exportName);
  for (const [alias, key] of Object.entries(TEMPLATE_KEY_ALIASES)) {
    if (stacks.some((stack) => stack.includes(alias))) return key;
  }
  for (const stripped of STRIPPED_KEYS_SORTED) {
    const key = STRIPPED_TO_KEY.get(stripped);
    if (key !== undefined && stacks.some((stack) => stack.includes(stripped))) return key;
  }
  return `file:${file}`;
}

export function isFieldNameCandidate(token: string): boolean {
  if (token.length < 2 || /\s/.test(token) || token.includes("/") || token.includes("\\")) return false;
  if (/^[_.[\]]/.test(token)) return false;
  if (/[_.[\]]/.test(token)) return true;
  return /^[A-Za-z]{2,}\d+$/.test(token) || /^[A-Za-z]+\d+[A-Za-z]+$/.test(token);
}

export function collectLeaves(
  value: unknown,
  logicalPath: string,
  out: { logicalKey: string; fieldName: string }[],
  trustAllStrings = false,
): void {
  if (typeof value === "string") {
    for (const token of value.split("|")) {
      const candidate = trustAllStrings ? token : token.trim();
      if (candidate.trim() !== "" && (trustAllStrings || isFieldNameCandidate(candidate))) {
        out.push({ logicalKey: logicalPath, fieldName: candidate });
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      collectLeaves(item, `${logicalPath}[${index}]`, out, trustAllStrings);
    });
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      collectLeaves(item, logicalPath ? `${logicalPath}.${key}` : key, out, trustAllStrings);
    }
  }
}

export interface MapperCollection {
  entries: SharedFieldEntry[];
  failures: string[];
  radioOptions: Map<string, Map<string, RadioFieldValue[]>>;
}

interface ProbeCandidate {
  kind: "inline" | "stateMapper" | "selectionHelper";
  template: string;
  exportName: string;
  arity: number;
  fn: (...args: unknown[]) => unknown;
}

function listExportFiles(rootDir: string, relDir = ""): string[] {
  const dir = relDir ? join(rootDir, relDir) : rootDir;
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listExportFiles(rootDir, rel));
    else if (/(?<!\.d|-fields-20\d{2})\.ts$/.test(entry.name) && !NON_MAPPER_FILES.has(entry.name)) out.push(rel);
  }
  return out.sort();
}

export async function collectMapperSharedFieldEntriesWithFailures(root: string): Promise<MapperCollection> {
  const exportDir = join(root, "src", "export");
  const files = listExportFiles(exportDir);
  const entries: SharedFieldEntry[] = [];
  const failures: string[] = [];
  const candidates: ProbeCandidate[] = [];
  const radioOptionSets = new Map<string, Map<string, Set<RadioFieldValue>>>();
  const optionsForTemplate = (template: string): Map<string, Set<RadioFieldValue>> => {
    const map = radioOptionSets.get(template) ?? new Map<string, Set<RadioFieldValue>>();
    radioOptionSets.set(template, map);
    return map;
  };
  for (const file of files) {
    const baseName = file.split("/").pop() ?? file;
    let mod: Record<string, unknown>;
    try {
      mod = await import(pathToFileURL(join(exportDir, file)).href);
    } catch (error) {
      failures.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const [exportName, value] of Object.entries(mod)) {
      if (Array.isArray(value) && /_CHECKBOXES$/i.test(exportName)) continue;
      if (baseName === "ut-ar-field-maps.ts" && exportName === "UT_TC40_FIELDS") continue;
      const leaves: { logicalKey: string; fieldName: string }[] = [];
      if (typeof value === "function") {
        const template = inferTemplateKey(baseName, exportName);
        if (/^map.+Fields(?:PyNr)?$/i.test(exportName) && value.length >= 1 && value.length <= 4) {
          candidates.push({
            kind: value.length <= 2 ? "inline" : "stateMapper",
            template,
            exportName,
            arity: value.length,
            fn: (...args: unknown[]) => Reflect.apply(value, undefined, args),
          });
          continue;
        }
        if (/(?:Radios|Checkboxes)$/i.test(exportName) && value.length >= 1 && value.length <= 4 && !template.startsWith("file:")) {
          candidates.push({
            kind: "selectionHelper",
            template,
            exportName,
            arity: value.length,
            fn: (...args: unknown[]) => Reflect.apply(value, undefined, args),
          });
          continue;
        }
        if (!/RowFields?$/i.test(exportName)) continue;
        const probes: unknown[][] =
          value.length === 2
            ? [
                [1, 0],
                [1, 1],
                [2, 0],
                [2, 1],
              ]
            : value.length === 1
              ? [[0], [1], [2]]
              : [];
        for (const args of probes) {
          let sample: unknown;
          try {
            sample = value(...args);
          } catch {
            continue;
          }
          const raw: { logicalKey: string; fieldName: string }[] = [];
          collectLeaves(sample, `${exportName}[${args.join(",")}]`, raw);
          for (const leaf of raw) {
            if (!leaf.fieldName.includes("NaN") && !leaf.fieldName.includes("undefined")) leaves.push(leaf);
          }
        }
      } else {
        const trustAllStrings = /(_FIELDS|_CHECKBOXES|_ROWS|FieldMaps?)$/i.test(exportName);
        collectLeaves(value, exportName, leaves, trustAllStrings);
      }
      const template = inferTemplateKey(baseName, exportName);
      for (const leaf of leaves) {
        entries.push({ template, logicalKey: leaf.logicalKey, fieldName: leaf.fieldName, value: leaf.logicalKey });
      }
    }
  }
  if (candidates.length > 0) {
    const existingKeys = new Set(entries.map((entry) => `${entry.template}\u0000${entry.fieldName}`));
    const inlineFixtures = buildInlineProbeFixtures();
    const stateFixtures = buildStateProbeFixtures();
    for (const candidate of candidates) {
      const optMap = optionsForTemplate(candidate.template);
      const probed =
        candidate.kind === "inline"
          ? probeInlineMapperFunction(candidate.fn, candidate.exportName, inlineFixtures, candidate.arity, optMap)
          : candidate.kind === "stateMapper"
            ? probeStateFieldMapperFunction(candidate.fn, candidate.exportName, stateFixtures, candidate.arity, optMap)
            : probeSelectionHelperFunction(candidate.fn, candidate.exportName, stateFixtures, candidate.arity, optMap);
      for (const leaf of probed) {
        const key = `${candidate.template}\u0000${leaf.fieldName}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        entries.push({ template: candidate.template, logicalKey: leaf.logicalKey, fieldName: leaf.fieldName, value: leaf.logicalKey });
      }
    }
  }
  const radioOptions = new Map<string, Map<string, RadioFieldValue[]>>();
  for (const [template, byField] of radioOptionSets) {
    if (byField.size === 0) continue;
    const out = new Map<string, RadioFieldValue[]>();
    for (const [fieldName, values] of byField) {
      if (values.size > 0) out.set(fieldName, [...values]);
    }
    if (out.size > 0) radioOptions.set(template, out);
  }
  return { entries, failures, radioOptions };
}

export async function collectMapperSharedFieldEntries(root: string): Promise<SharedFieldEntry[]> {
  const { entries, failures } = await collectMapperSharedFieldEntriesWithFailures(root);
  if (failures.length > 0) {
    throw new Error(`mapper module import failures: ${failures.join("; ")}`);
  }
  return entries;
}

export function mappedFieldsByTemplate(entries: readonly SharedFieldEntry[]): Map<string, Set<string>> {
  const byTemplate = new Map<string, Set<string>>();
  for (const entry of entries) {
    const set = byTemplate.get(entry.template) ?? new Set<string>();
    set.add(entry.fieldName);
    byTemplate.set(entry.template, set);
  }
  return byTemplate;
}

export function mappedLogicalKeysByTemplate(entries: readonly SharedFieldEntry[]): Map<string, Map<string, string[]>> {
  const byTemplate = new Map<string, Map<string, string[]>>();
  for (const entry of entries) {
    const byField = byTemplate.get(entry.template) ?? new Map<string, string[]>();
    const list = byField.get(entry.fieldName) ?? [];
    if (!list.includes(entry.logicalKey)) list.push(entry.logicalKey);
    byField.set(entry.fieldName, list);
    byTemplate.set(entry.template, byField);
  }
  return byTemplate;
}
