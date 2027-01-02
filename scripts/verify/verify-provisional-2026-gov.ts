import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  PROVISIONAL_2026_PARAMS,
  type Provisional2026WarningCode,
  type ProvisionalParamEntry,
} from "../../src/tax/states/provisional-params.js";

export interface ProvisionalGovTarget {
  readonly formName: string;
  readonly agency: string;
  readonly url: string;
}

export interface ProvisionalGovEntrySummary {
  readonly code: string;
  readonly state: string;
  readonly taxYear: number;
  readonly parameter: string;
  readonly status: ProvisionalParamEntry["status"];
  readonly target: ProvisionalGovTarget | null;
  readonly sourceCitation?: string;
  readonly publicationTitle?: string;
  readonly verifiedDate?: string;
}

export interface ProvisionalGovAuditReport {
  readonly ok: boolean;
  readonly total: number;
  readonly confirmed: readonly ProvisionalGovEntrySummary[];
  readonly unconfirmed: readonly ProvisionalGovEntrySummary[];
  readonly errors: readonly string[];
}

export interface LiveGovCheckResult {
  readonly url: string;
  readonly ok: boolean;
  readonly status: number | null;
  readonly error?: string;
}

export const PROVISIONAL_2026_GOV_SOURCES: Record<Provisional2026WarningCode, ProvisionalGovTarget> = {
  AR_ADDITIONAL_CREDIT_2026_ESTIMATE: {
    formName: "Form AR1000F (2026) Additional Qualified Personal Tax Credit",
    agency: "Arkansas Department of Finance and Administration",
    url: "https://www.dfa.arkansas.gov/office/taxes/income-tax-administration/individual-income-tax/forms/",
  },
  AR_LOW_INCOME_TABLE_2026_ESTIMATE: {
    formName: "Form AR1000F (2026) Low-Income Tax Tables",
    agency: "Arkansas Department of Finance and Administration",
    url: "https://www.dfa.arkansas.gov/office/taxes/income-tax-administration/individual-income-tax/forms/",
  },
  AR_TAX_TABLES_2026_ESTIMATE: {
    formName: "Form AR1000F (2026) Regular Tax Tables and Standard Deduction",
    agency: "Arkansas Department of Finance and Administration",
    url: "https://www.dfa.arkansas.gov/office/taxes/income-tax-administration/individual-income-tax/forms/",
  },
  CA_CALEITC_YCTC_2026_ESTIMATE: {
    formName: "Form FTB 3514 (2026) California Earned Income Tax Credit and Young Child Tax Credit",
    agency: "California Franchise Tax Board",
    url: "https://www.ftb.ca.gov/file/personal/credits/california-earned-income-tax-credit.html",
  },
  DC_CHILDLESS_EITC_2026_ESTIMATE: {
    formName: "Form D-40 (2026) Childless Earned Income Tax Credit Worksheet",
    agency: "DC Office of Tax and Revenue",
    url: "https://otr.cfo.dc.gov/page/individual-income-tax-forms",
  },
  DC_STANDARD_DEDUCTION_2026_ESTIMATE: {
    formName: "Form D-40 (2026) Standard Deduction",
    agency: "DC Office of Tax and Revenue",
    url: "https://otr.cfo.dc.gov/page/individual-income-tax-forms",
  },
  ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE: {
    formName: "Form 40 (2026) Rate Schedule and Zero-Tax Threshold",
    agency: "Idaho State Tax Commission",
    url: "https://tax.idaho.gov/taxes/income-tax/individual-income/forms/",
  },
  MD_CDCC_AGI_CAP_2026_ESTIMATE: {
    formName: "Form 502CR (2026) Child and Dependent Care Credit",
    agency: "Comptroller of Maryland",
    url: "https://www.marylandcomptroller.gov/content/dam/mdcomp/tax/forms/2026/502cr.pdf",
  },
  MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE: {
    formName: "Form MI-1040 Schedule 1 (2026) Senior Interest, Dividend, and Capital Gain Subtraction",
    agency: "Michigan Department of Treasury",
    url: "https://www.michigan.gov/taxes/-/media/Project/Websites/taxes/Forms/IIT/TY2026/Schedule-1.pdf",
  },
  NY_IT214_2026_ESTIMATE: {
    formName: "Form IT-214 (2026) Real Property Tax Credit",
    agency: "NYS Department of Taxation and Finance",
    url: "https://www.tax.ny.gov/pit/credits/real_property_tax_credit.htm",
  },
  OR_KIDS_CREDIT_2026_ESTIMATE: {
    formName: "Form OR-40 (2026) Oregon Kids Credit",
    agency: "Oregon Department of Revenue",
    url: "https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_2026.pdf",
  },
  OR_MULTNOMAH_PFA_2026_RATE_REVIEW: {
    formName: "Multnomah County Preschool for All Tax (2026)",
    agency: "City of Portland Revenue Division",
    url: "https://www.portland.gov/revenue/personal-tax",
  },
  OR_TAX_TABLES_2026_ESTIMATE: {
    formName: "Form OR-40 (2026) Tax Tables and Indexed Parameters",
    agency: "Oregon Department of Revenue",
    url: "https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_2026.pdf",
  },
  OR_WFHDC_2026_ESTIMATE: {
    formName: "Publication OR-17 (2026) WFHDC Income Limits and 2026 HHS FPL Units",
    agency: "Oregon Department of Revenue",
    url: "https://www.oregon.gov/dor/forms/FormsPubs/publication-or-17_101-431_2026.pdf",
  },
};

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const URL_TOKEN_PATTERN = /https:\/\/[^\s,;)>]+/g;
const VERIFICATION_GAPS_COUNTS_PATTERN = /provisional-params\.ts`\s*\((\d+)\s+confirmed,\s+(\d+)\s+blocking/;

export function isOfficialGovUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && parsed.hostname.toLowerCase().endsWith(".gov");
  } catch {
    return false;
  }
}

export function citationHasOfficialGovUrl(citation: string): boolean {
  const matches = citation.match(URL_TOKEN_PATTERN) ?? [];
  return matches.some((candidate) => isOfficialGovUrl(candidate));
}

export function auditProvisional2026Params(
  options: {
    readonly params?: Readonly<Record<string, ProvisionalParamEntry>>;
    readonly govSources?: Readonly<Record<string, ProvisionalGovTarget>>;
    readonly verificationGapsText?: string;
    readonly root?: string;
  } = {},
): ProvisionalGovAuditReport {
  const params: Readonly<Record<string, ProvisionalParamEntry>> = options.params ?? PROVISIONAL_2026_PARAMS;
  const govSources: Readonly<Record<string, ProvisionalGovTarget>> = options.govSources ?? PROVISIONAL_2026_GOV_SOURCES;
  const root = resolve(options.root ?? process.cwd());
  const verificationGapsText = options.verificationGapsText ?? readFileSync(resolve(root, "docs/VERIFICATION_GAPS.md"), "utf8");

  const errors: string[] = [];
  const confirmed: ProvisionalGovEntrySummary[] = [];
  const unconfirmed: ProvisionalGovEntrySummary[] = [];

  for (const [key, entry] of Object.entries(params)) {
    if (entry.code !== key) {
      errors.push(`Registry key ${key} does not match entry.code ${entry.code}`);
    }
    const target = govSources[key] ?? null;
    if (target === null) {
      errors.push(`${key}: missing official .gov target publication in PROVISIONAL_2026_GOV_SOURCES`);
    } else if (!isOfficialGovUrl(target.url)) {
      errors.push(`${key}: target URL "${target.url}" is not an https:// .gov URL`);
    }

    if (entry.status === "confirmed") {
      const citation = (entry.sourceCitation ?? "").trim();
      const title = (entry.publicationTitle ?? "").trim();
      const verifiedDate = (entry.verifiedDate ?? "").trim();
      if (citation.length === 0) {
        errors.push(`${key}: confirmed entry is missing sourceCitation`);
      } else if (!citationHasOfficialGovUrl(citation)) {
        errors.push(`${key}: confirmed entry sourceCitation must include an https:// .gov URL`);
      }
      if (title.length === 0) {
        errors.push(`${key}: confirmed entry is missing publicationTitle`);
      }
      if (!ISO_DATE_PATTERN.test(verifiedDate)) {
        errors.push(`${key}: confirmed entry verifiedDate must be YYYY-MM-DD`);
      }
    }

    if (!verificationGapsText.includes(`\`${key}\``)) {
      errors.push(`${key}: missing from docs/VERIFICATION_GAPS.md`);
    }

    const summary: ProvisionalGovEntrySummary = {
      code: entry.code,
      state: entry.state,
      taxYear: entry.taxYear,
      parameter: entry.parameter,
      status: entry.status,
      target,
      ...(entry.sourceCitation !== undefined ? { sourceCitation: entry.sourceCitation } : {}),
      ...(entry.publicationTitle !== undefined ? { publicationTitle: entry.publicationTitle } : {}),
      ...(entry.verifiedDate !== undefined ? { verifiedDate: entry.verifiedDate } : {}),
    };
    if (entry.status === "confirmed") confirmed.push(summary);
    else unconfirmed.push(summary);
  }

  for (const sourceKey of Object.keys(govSources)) {
    if (!(sourceKey in params)) {
      errors.push(`PROVISIONAL_2026_GOV_SOURCES contains unknown key ${sourceKey}`);
    }
  }

  const countMatch = verificationGapsText.match(VERIFICATION_GAPS_COUNTS_PATTERN);
  if (countMatch === null) {
    errors.push("docs/VERIFICATION_GAPS.md is missing the provisional-params.ts confirmed/blocking count summary");
  } else {
    const docConfirmed = Number(countMatch[1]);
    const docBlocking = Number(countMatch[2]);
    if (docConfirmed !== confirmed.length || docBlocking !== unconfirmed.length) {
      errors.push(
        `docs/VERIFICATION_GAPS.md reports (${docConfirmed} confirmed, ${docBlocking} blocking) but PROVISIONAL_2026_PARAMS has (${confirmed.length} confirmed, ${unconfirmed.length} blocking)`,
      );
    }
  }

  return { ok: errors.length === 0, total: confirmed.length + unconfirmed.length, confirmed, unconfirmed, errors };
}

const BROWSER_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export async function checkLiveGovSources(
  entries: readonly ProvisionalGovEntrySummary[],
  fetchImpl: typeof fetch = fetch,
): Promise<readonly LiveGovCheckResult[]> {
  const uniqueUrls = [...new Set(entries.map((entry) => entry.target?.url).filter((url): url is string => typeof url === "string"))];
  const results: LiveGovCheckResult[] = [];
  for (const url of uniqueUrls) {
    try {
      const headResponse = await fetchImpl(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(10_000) });
      const response =
        headResponse.status === 405 || headResponse.status === 403
          ? await fetchImpl(url, {
              method: "GET",
              redirect: "follow",
              headers: { "User-Agent": BROWSER_USER_AGENT },
              signal: AbortSignal.timeout(10_000),
            })
          : headResponse;
      results.push({ url, ok: response.ok, status: response.status });
    } catch (error) {
      results.push({ url, ok: false, status: null, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

function formatHumanReport(report: ProvisionalGovAuditReport, liveChecks: readonly LiveGovCheckResult[] | null): string {
  const lines: string[] = [
    `2026 Provisional Parameter .gov Verification (${report.confirmed.length} confirmed, ${report.unconfirmed.length} unconfirmed, ${report.total} total)`,
    "",
    "Unconfirmed 2026 entries requiring official .gov publication verification:",
  ];
  for (const entry of report.unconfirmed) {
    const form = entry.target ? `${entry.target.formName} — ${entry.target.agency}` : "MISSING TARGET";
    const url = entry.target ? entry.target.url : "MISSING URL";
    lines.push(`- [${entry.state}] ${entry.code} (${entry.status}) | ${entry.parameter}`);
    lines.push(`  Target: ${form}`);
    lines.push(`  Source: ${url}`);
  }
  if (liveChecks !== null) {
    lines.push("", "Live .gov reachability checks:");
    for (const check of liveChecks) {
      const detail = check.status !== null ? `HTTP ${check.status}` : (check.error ?? "request failed");
      lines.push(`- ${check.ok ? "OK" : "FAIL"} (${detail}) ${check.url}`);
    }
  }
  if (report.errors.length > 0) {
    lines.push("", "Validation errors:");
    for (const err of report.errors) lines.push(`- ${err}`);
  } else {
    lines.push("", "Offline metadata and docs/VERIFICATION_GAPS.md parity: OK");
  }
  return `${lines.join("\n")}\n`;
}

async function main(argv: string[]): Promise<number> {
  const live = argv.includes("--live");
  const json = argv.includes("--json");
  const checkAll = argv.includes("--all");
  const report = auditProvisional2026Params();
  const liveTargets = checkAll ? [...report.confirmed, ...report.unconfirmed] : report.unconfirmed;
  const liveChecks = live ? await checkLiveGovSources(liveTargets) : null;
  const liveOk = liveChecks === null || liveChecks.every((check) => check.ok);
  if (json) {
    process.stdout.write(`${JSON.stringify({ ...report, ...(liveChecks !== null ? { liveChecks } : {}) }, null, 2)}\n`);
  } else {
    process.stdout.write(formatHumanReport(report, liveChecks));
  }
  return report.ok && liveOk ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
