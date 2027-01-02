import {
  AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
  AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
  CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
  OFFICIAL_IRS_FORM_TEMPLATE_KEYS,
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
  PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
} from "../../src/export/acroform-manifest.js";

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
