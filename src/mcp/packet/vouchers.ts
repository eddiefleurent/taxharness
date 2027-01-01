import { join } from "node:path";
import {
  buildPaymentVouchersPacket,
  type PaymentVoucherFiler,
  type PaymentVoucherFormKey,
  type PaymentVoucherTemplates,
} from "../../export/index.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { isUnpinnedNextYearTemplate, loadLocalTemplate, readLocalPdfTemplate } from "../../workspace/local-templates.js";
import type { FilerIdentity } from "../filer/input.js";
import { type WrittenFile, writePdfExclusive } from "../io/local-fs.js";
import type { StatePacketFile } from "./states.js";
import { LocalTemplateError, wrapTemplateLoad } from "./template-error.js";

interface VoucherPacketOptions {
  includeVouchers: boolean;
  includeExtension4868: boolean;
  amountPayingCents?: number;
}

type VoucherOptionsParse = { ok: true; options: VoucherPacketOptions } | { ok: false; error: string };

interface VoucherPacketSummary {
  balanceDueCents: number;
  estimatedTaxThresholdMet: boolean;
  totalEstimatedTaxCents: number;
}

const VOUCHER_FILES: ReadonlyArray<{ key: PaymentVoucherFormKey; kind: string; filename: string; template: string }> = [
  { key: "f1040v", kind: "form_1040v_voucher", filename: "04-form-1040v-payment-voucher.pdf", template: "f1040v.pdf" },
  { key: "f4868", kind: "form_4868_extension", filename: "05-form-4868-extension.pdf", template: "f4868.pdf" },
  { key: "f1040es", kind: "form_1040es_quarterly", filename: "06-form-1040es-quarterly.pdf", template: "f1040es.pdf" },
];

const VOUCHER_WARNING_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["Form 1040-V", "f1040v.pdf"],
  ["Form 4868", "f4868.pdf"],
  ["Form 1040-ES", "f1040es.pdf"],
];

function isAwaitingOptionalVoucher(warning: string, rootDir: string, taxYear: number): boolean {
  const match = VOUCHER_WARNING_PREFIXES.find(([prefix]) => warning.startsWith(`${prefix} template not provided; skipped.`));
  return match ? isUnpinnedNextYearTemplate(rootDir, taxYear, match[1]) : false;
}

export function parseVoucherOptions(rawArgs: Record<string, unknown>): VoucherOptionsParse {
  for (const name of ["includeVouchers", "includeExtension4868"] as const) {
    if (rawArgs[name] !== undefined && typeof rawArgs[name] !== "boolean") {
      return { ok: false, error: `Invalid ${name}: must be a boolean.` };
    }
  }
  const amount = rawArgs.amountPayingCents;
  if (amount !== undefined && (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0)) {
    return { ok: false, error: "Invalid amountPayingCents: must be a non-negative integer number of cents." };
  }
  return {
    ok: true,
    options: {
      includeVouchers: rawArgs.includeVouchers !== false,
      includeExtension4868: rawArgs.includeExtension4868 === true,
      ...(typeof amount === "number" ? { amountPayingCents: amount } : {}),
    },
  };
}

function toPaymentVoucherFiler(filer: FilerIdentity | undefined): PaymentVoucherFiler | undefined {
  if (!filer) return undefined;
  return {
    firstName: filer.primary.first,
    lastName: filer.primary.last,
    ssn: filer.primary.ssn,
    ...(filer.spouse ? { spouseFirstName: filer.spouse.first, spouseLastName: filer.spouse.last, spouseSsn: filer.spouse.ssn } : {}),
    address: filer.streetAddress,
    ...(filer.apt ? { apartment: filer.apt } : {}),
    city: filer.city,
    state: filer.state,
    zipCode: filer.zip,
  };
}

export async function writeVoucherPackets(args: {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  templatesRoot: string | null;
  repoRoot?: string;
  filer: FilerIdentity | undefined;
  flatten: boolean;
  outputDir: string;
  writtenFiles: WrittenFile[];
  files: StatePacketFile[];
  options: VoucherPacketOptions;
  overwrite?: boolean;
}): Promise<{ summary: VoucherPacketSummary; voucherWarnings: string[] }> {
  const { input, result, templatesRoot, filer, flatten, outputDir, writtenFiles, files, options, overwrite = false } = args;
  const templates: PaymentVoucherTemplates = {};
  if (templatesRoot !== null) {
    for (const voucher of VOUCHER_FILES) {
      const bytes = await wrapTemplateLoad(
        () =>
          args.repoRoot
            ? loadLocalTemplate(args.repoRoot, input.taxYear, voucher.key)
            : readLocalPdfTemplate(join(templatesRoot, voucher.template)),
        voucher.key,
      );
      if (bytes) templates[voucher.key] = bytes;
    }
  }
  const packet = await buildPaymentVouchersPacket(input, result, templates, {
    filer: toPaymentVoucherFiler(filer),
    flatten,
    strict: true,
    includeForm1040V: options.includeVouchers,
    includeForm4868: options.includeExtension4868,
    includeForm1040ES: options.includeVouchers,
    ...(options.amountPayingCents !== undefined ? { amountPayingCents: options.amountPayingCents } : {}),
  });
  if (templatesRoot !== null) {
    const manifestRoot = args.repoRoot ?? templatesRoot;
    const missing = packet.warnings.find(
      (warning) => /template not provided; skipped\.$/.test(warning) && !isAwaitingOptionalVoucher(warning, manifestRoot, input.taxYear),
    );
    if (missing) {
      throw new LocalTemplateError("Export blocked: required IRS PDF template is missing locally. Run make fetch-forms.");
    }
  }
  for (const voucher of VOUCHER_FILES) {
    const bytes = packet.forms[voucher.key];
    if (!bytes) continue;
    const path = join(outputDir, voucher.filename);
    writePdfExclusive(path, bytes, writtenFiles, overwrite);
    files.push({ kind: voucher.kind, path, bytes: bytes.byteLength, isOfficialForm: true });
  }
  return {
    summary: {
      balanceDueCents: packet.balanceDueCents,
      estimatedTaxThresholdMet: packet.quarterlyEstimatedTax.thresholdMet,
      totalEstimatedTaxCents: packet.totalEstimatedTaxCents,
    },
    voucherWarnings: packet.warnings,
  };
}
