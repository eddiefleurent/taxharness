import type { AmendmentStateTemplateKey, OfficialIrsFormKey, OfficialStateTemplateKey } from "../../export/index.js";
import { hasOfficialAcroFormTemplates } from "../../export/index.js";
import { TaxYearSchema } from "../../tax/core/schemas.js";

export interface TemplateAssetEnv {
  LOAD_OFFICIAL_IRS_TEMPLATE?: (key: OfficialIrsFormKey, taxYear?: number) => Promise<Uint8Array | undefined>;
  LOAD_OFFICIAL_STATE_TEMPLATE?: (
    key: OfficialStateTemplateKey | AmendmentStateTemplateKey,
    taxYear?: number,
  ) => Promise<Uint8Array | undefined>;
}

const PDF_MAGIC = "%PDF-";
const DECODER = new TextDecoder();

function isPdfBytes(bytes: Uint8Array | undefined): bytes is Uint8Array {
  return Boolean(bytes && bytes.byteLength >= PDF_MAGIC.length && DECODER.decode(bytes.subarray(0, 5)) === PDF_MAGIC);
}

export async function loadOfficialIrsTemplate(
  env: TemplateAssetEnv | undefined,
  _requestUrl: string,
  taxYear: number,
  key: OfficialIrsFormKey,
): Promise<Uint8Array | undefined> {
  const isContinuousUseAmendment = key === "f1040x" && TaxYearSchema.safeParse(taxYear).success;
  if (!hasOfficialAcroFormTemplates(taxYear) && !isContinuousUseAmendment) return undefined;
  if (env?.LOAD_OFFICIAL_IRS_TEMPLATE) {
    const bytes = await env.LOAD_OFFICIAL_IRS_TEMPLATE(key, taxYear);
    return isPdfBytes(bytes) ? bytes : undefined;
  }
  return undefined;
}

export async function loadOfficialStateTemplate(
  env: TemplateAssetEnv | undefined,
  _requestUrl: string,
  taxYear: number,
  key: OfficialStateTemplateKey | AmendmentStateTemplateKey,
): Promise<Uint8Array | undefined> {
  if (!hasOfficialAcroFormTemplates(taxYear)) return undefined;
  if (env?.LOAD_OFFICIAL_STATE_TEMPLATE) {
    const bytes = await env.LOAD_OFFICIAL_STATE_TEMPLATE(key, taxYear);
    return isPdfBytes(bytes) ? bytes : undefined;
  }
  return undefined;
}
