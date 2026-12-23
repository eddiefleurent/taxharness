import { z } from "zod";
import { DOCUMENT_FORMS, type TaxReturnInputDraft } from "../core/index.js";

export const documentLabels = {
  primaryW2: "My W-2",
  spouseW2: "Spouse’s W-2",
  interest: "1099-INT",
  dividends: "1099-DIV",
  pension: "1099-R",
  contractor: "1099-NEC",
  miscellaneous: "1099-MISC",
  brokerage: "1099-B",
  socialSecurity: "SSA-1099",
  digitalAssets: "1099-DA",
  hsaDistribution: "1099-SA",
  studentLoanInterest: "1098-E",
  paymentCard: "1099-K",
};
const ExpectedDocumentSchema = z.strictObject({
  form: z.enum(DOCUMENT_FORMS),
  issuer: z.string().trim().min(1).max(80),
  nickname: z.string().trim().max(32).optional(),
  status: z.enum(["expected", "waiting", "corrected", "inapplicable"]),
});
export function documentKey(item: z.infer<typeof ExpectedDocumentSchema>) {
  return JSON.stringify([item.form, issuerKey(item.issuer), issuerKey(item.nickname ?? "")]);
}
export const InventorySchema = z
  .array(ExpectedDocumentSchema)
  .max(64)
  .refine((items) => new Set(items.map(documentKey)).size === items.length);
export type Inventory = z.infer<typeof InventorySchema>;
export type ExpectedDocument = Inventory[number];

function issuerKey(label: string) {
  return label.trim().normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
}

function uniqueBrokers(input: TaxReturnInputDraft, source: "1099-b" | "crypto"): string[] {
  const seen = new Set<string>();
  const brokers: string[] = [];
  for (const lot of input.capitalLots ?? []) {
    if (lot.source !== source) continue;
    const key = issuerKey(lot.broker);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    brokers.push(lot.broker);
  }
  return brokers;
}

export function reconcileInventory(input: TaxReturnInputDraft, inventory: Inventory) {
  const wages = input.w2s ?? [];
  const ssaCount = (input.ssa1099s ?? []).length;
  const issued: Record<ExpectedDocument["form"], string[]> = {
    primaryW2: wages.filter((w) => w.owner === "primary" && !w.ownerUncertain).map((w) => w.employer),
    spouseW2: wages.filter((w) => w.owner === "spouse" && !w.ownerUncertain).map((w) => w.employer),
    interest: (input.form1099Ints ?? []).map((r) => r.payer),
    dividends: (input.form1099Divs ?? []).map((r) => r.payer),
    pension: (input.form1099Rs ?? []).map((r) => r.payer),
    contractor: (input.form1099Necs ?? []).map((r) => r.payer),
    miscellaneous: (input.form1099Miscs ?? []).map((r) => r.payer),
    brokerage: uniqueBrokers(input, "1099-b"),
    socialSecurity: [],
    digitalAssets: uniqueBrokers(input, "crypto"),
    hsaDistribution: (input.form1099SAs ?? []).map((r) => r.payerName ?? "").filter(Boolean),
    studentLoanInterest: (input.form1098Es ?? []).map((r) => r.lenderName ?? "").filter(Boolean),
    paymentCard: (input.form1099Ks ?? []).map((r) => r.payerName ?? "").filter(Boolean),
  };
  return inventory.map(({ form, issuer, status }, index) => {
    const key = issuerKey(issuer);
    const copies = form === "socialSecurity" ? ssaCount : issued[form].filter((value) => issuerKey(value) === key).length;
    const requested = inventory.filter(
      (item) => item.form === form && item.status !== "inapplicable" && (form === "socialSecurity" || issuerKey(item.issuer) === key),
    ).length;
    const ambiguousOwner =
      (form === "primaryW2" || form === "spouseW2") && wages.some((w) => w.ownerUncertain && issuerKey(w.employer) === key);
    const result =
      ambiguousOwner || status === "corrected" || copies > 1 || (copies > 0 && (requested > 1 || status !== "expected"))
        ? "review"
        : status === "inapplicable"
          ? "excluded"
          : copies === 1
            ? "matched"
            : status === "waiting"
              ? "waiting"
              : "missing";
    return { index, form, result } as const;
  });
}

export function expectedFromPrior(input: TaxReturnInputDraft) {
  const items: Pick<ExpectedDocument, "form" | "issuer">[] = [];
  function add(form: ExpectedDocument["form"], issuer: string) {
    if (issuer.trim()) items.push({ form, issuer: issuer.trim() });
  }
  for (const w of input.w2s ?? []) add(w.owner === "spouse" ? "spouseW2" : "primaryW2", w.employer);
  for (const [form, rows] of [
    ["interest", input.form1099Ints],
    ["dividends", input.form1099Divs],
    ["pension", input.form1099Rs],
    ["contractor", input.form1099Necs],
    ["miscellaneous", input.form1099Miscs],
  ] as const) {
    for (const row of rows ?? []) add(form, row.payer);
  }
  for (const broker of uniqueBrokers(input, "1099-b")) add("brokerage", broker);
  for (const broker of uniqueBrokers(input, "crypto")) add("digitalAssets", broker);
  if ((input.ssa1099s ?? []).length > 0) add("socialSecurity", "Social Security Administration");
  for (const row of input.form1099SAs ?? []) if (row.payerName) add("hsaDistribution", row.payerName);
  for (const row of input.form1098Es ?? []) if (row.lenderName) add("studentLoanInterest", row.lenderName);
  for (const row of input.form1099Ks ?? []) if (row.payerName) add("paymentCard", row.payerName);
  return items;
}

export function openingInventory(input: TaxReturnInputDraft): Inventory {
  return (input.carryoverLedger?.expectedDocuments ?? []).map((d) => ({ ...d, status: "expected" }));
}

export function mergeInventory(input: TaxReturnInputDraft, overrides: Inventory = []): { merged: Inventory; carried: Inventory } {
  const counts = new Map<string, number>();
  const keyOf = (item: ExpectedDocument) => documentKey({ ...item, nickname: undefined });
  for (const item of overrides) {
    const key = keyOf(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const carried = openingInventory(input).filter((item) => {
    const key = keyOf(item);
    const count = counts.get(key) ?? 0;
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  });
  return { merged: [...overrides, ...carried], carried };
}
