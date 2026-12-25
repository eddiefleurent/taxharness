import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { Form1099Div, Form1099Int, TaxYear } from "../core/schemas.js";
import {
  FEDERALLY_EXEMPT_TERRITORIES,
  muniInterestRuleFor,
  type StateMuniInterestRule,
  UT_RECIPROCAL_EXEMPT_STATES,
} from "./muni-interest-rules.js";
import { stateName } from "./registry.js";
import type { FilingStateCode } from "./types.js";

export interface StateMuniInterestSummary {
  readonly outOfStateMuniInterestCents: number;
  readonly inStateExemptInterestCents: number;
  readonly taxableIntCents: number;
  readonly taxableDivCents: number;
  readonly muniInterestWarnings: EngineWarning[];
}

function normalizeStateCode(value: string | undefined): string {
  return value?.trim().toUpperCase() ?? "";
}

interface MuniInterestInput {
  readonly form1099Ints: ReadonlyArray<Pick<Form1099Int, "box8TaxExemptInterestCents" | "state" | "bondIssuerState">>;
  readonly form1099Divs: ReadonlyArray<
    Pick<
      Form1099Div,
      | "exemptInterestDividendsCents"
      | "inStateExemptInterestDividendsCents"
      | "usTerritoryExemptInterestDividendsCents"
      | "inStateMuniAssetPercent"
      | "state"
    >
  >;
  readonly taxYear?: TaxYear;
}

interface DivSplitResult {
  readonly taxableCents: number;
  readonly exemptCents: number;
  readonly unlabeled: boolean;
  readonly territoryFundDisallowed: boolean;
  readonly thresholdNotMet: boolean;
  readonly thresholdUnverified: boolean;
}

const ZERO_DIV_SPLIT: DivSplitResult = {
  taxableCents: 0,
  exemptCents: 0,
  unlabeled: false,
  territoryFundDisallowed: false,
  thresholdNotMet: false,
  thresholdUnverified: false,
};

function resolvedIntIssuerState(form: Pick<Form1099Int, "state" | "bondIssuerState">, rule: StateMuniInterestRule): string {
  if (rule.useBondIssuerStateOnly) return normalizeStateCode(form.bondIssuerState);
  return normalizeStateCode(form.bondIssuerState) || normalizeStateCode(form.state);
}

function isExemptIssuer(issuer: string, rule: StateMuniInterestRule, taxYear?: TaxYear): boolean {
  if (issuer.length === 0) return false;
  if (FEDERALLY_EXEMPT_TERRITORIES.has(issuer)) return true;
  if (rule.treatment === "all_muni_taxable") return false;
  if (rule.treatment === "reciprocal_taxable" && issuer === "NH" && taxYear !== undefined && taxYear <= 2024) return false;
  if (rule.treatment === "reciprocal_taxable") return UT_RECIPROCAL_EXEMPT_STATES.has(issuer);
  return issuer === rule.state;
}

function split1099Int(
  form: Pick<Form1099Int, "box8TaxExemptInterestCents" | "state" | "bondIssuerState">,
  rule: StateMuniInterestRule,
  taxYear?: TaxYear,
): { taxableCents: number; exemptCents: number; unlabeled: boolean } {
  const amount = Math.max(0, form.box8TaxExemptInterestCents);
  if (amount <= 0) return { taxableCents: 0, exemptCents: 0, unlabeled: false };
  if (rule.treatment === "all_muni_exempt") return { taxableCents: 0, exemptCents: amount, unlabeled: false };
  const issuer = resolvedIntIssuerState(form, rule);
  if (isExemptIssuer(issuer, rule, taxYear)) return { taxableCents: 0, exemptCents: amount, unlabeled: false };
  if (rule.treatment === "all_muni_taxable") return { taxableCents: amount, exemptCents: 0, unlabeled: false };
  return { taxableCents: amount, exemptCents: 0, unlabeled: issuer.length === 0 };
}

function split1099Div(
  form: Pick<
    Form1099Div,
    | "exemptInterestDividendsCents"
    | "inStateExemptInterestDividendsCents"
    | "usTerritoryExemptInterestDividendsCents"
    | "inStateMuniAssetPercent"
    | "state"
  >,
  rule: StateMuniInterestRule,
  taxYear?: TaxYear,
): DivSplitResult {
  const amount = Math.max(0, form.exemptInterestDividendsCents);
  if (amount <= 0) return ZERO_DIV_SPLIT;
  if (rule.treatment === "all_muni_exempt") return { ...ZERO_DIV_SPLIT, exemptCents: amount };
  const issuer = normalizeStateCode(form.state);
  const issuerIsTerritory = FEDERALLY_EXEMPT_TERRITORIES.has(issuer);
  const hasExplicitTerritory = form.usTerritoryExemptInterestDividendsCents !== undefined;
  const hasExplicitInState = form.inStateExemptInterestDividendsCents !== undefined;
  const useIssuerTerritoryDefault =
    issuerIsTerritory && !hasExplicitTerritory && (rule.treatment === "all_muni_taxable" || !hasExplicitInState);
  const rawTerritoryCents = hasExplicitTerritory
    ? Math.min(amount, Math.max(0, form.usTerritoryExemptInterestDividendsCents ?? 0))
    : useIssuerTerritoryDefault
      ? amount
      : 0;
  if (rule.disallowsTerritoryFundPassthrough) {
    return { ...ZERO_DIV_SPLIT, taxableCents: amount, territoryFundDisallowed: rawTerritoryCents > 0 };
  }
  const remainingAfterTerritoryCents = sumSafeCents([amount, -rawTerritoryCents]);
  if (rule.treatment === "all_muni_taxable") {
    return { ...ZERO_DIV_SPLIT, taxableCents: remainingAfterTerritoryCents, exemptCents: rawTerritoryCents };
  }
  const issuerExemptInState = !issuerIsTerritory && isExemptIssuer(issuer, rule, taxYear);
  const rawInStateExemptCents = hasExplicitInState
    ? Math.min(remainingAfterTerritoryCents, Math.max(0, form.inStateExemptInterestDividendsCents ?? 0))
    : issuerExemptInState
      ? remainingAfterTerritoryCents
      : 0;
  const unlabeled =
    !hasExplicitInState && !issuerExemptInState && !issuerIsTerritory && remainingAfterTerritoryCents > 0 && issuer.length === 0;
  let allowedTerritoryCents = rawTerritoryCents;
  let allowedInStateExemptCents = rawInStateExemptCents;
  let thresholdNotMet = false;
  let thresholdUnverified = false;
  const thresholdSubjectCents = rule.thresholdAppliesToTerritoryDivs
    ? sumSafeCents([rawTerritoryCents, rawInStateExemptCents])
    : rawInStateExemptCents;
  if (rule.minFundAssetPercent !== undefined && thresholdSubjectCents > 0) {
    if (form.inStateMuniAssetPercent === undefined) {
      thresholdUnverified = true;
    } else if (form.inStateMuniAssetPercent < rule.minFundAssetPercent) {
      allowedInStateExemptCents = 0;
      if (rule.thresholdAppliesToTerritoryDivs) allowedTerritoryCents = 0;
      thresholdNotMet = true;
    }
  }
  const exemptCents = sumSafeCents([allowedTerritoryCents, allowedInStateExemptCents]);
  return {
    taxableCents: sumSafeCents([amount, -exemptCents]),
    exemptCents,
    unlabeled,
    territoryFundDisallowed: false,
    thresholdNotMet,
    thresholdUnverified,
  };
}

function buildUnlabeledWarning(rule: StateMuniInterestRule, hasUnlabeledInt: boolean, hasUnlabeledDiv: boolean): EngineWarning {
  const name = stateName(rule.state);
  const code = rule.warningCode ?? "STATE_MUNI_BOND_STATE_REVIEW";
  const intField = rule.useBondIssuerStateOnly ? `bondIssuerState ${rule.state}` : `state ${rule.state}`;
  if (hasUnlabeledInt && hasUnlabeledDiv) {
    return {
      code,
      message: `Form 1099-INT Box 8 tax-exempt interest and Form 1099-DIV Box 12 exempt-interest dividends without an issuer state were included in ${name} taxable income; specify ${intField} on 1099-INT or state ${rule.state} / inStateExemptInterestDividendsCents on 1099-DIV for ${name} obligations.`,
    };
  }
  if (hasUnlabeledDiv) {
    return {
      code,
      message: `Form 1099-DIV Box 12 exempt-interest dividends without a state code or in-state breakdown were included in ${name} taxable income; specify state ${rule.state} or inStateExemptInterestDividendsCents if any portion is from ${name} obligations.`,
    };
  }
  return {
    code,
    message: `Form 1099-INT Box 8 tax-exempt interest without an issuer state was included in ${name} taxable income; specify ${intField} if the interest is from ${name} obligations.`,
  };
}

export function stateMuniInterestSummary(
  input: MuniInterestInput,
  state: FilingStateCode,
  math?: Pick<LineMath, "line">,
): StateMuniInterestSummary {
  const rule = muniInterestRuleFor(state);
  if (!rule) {
    return {
      outOfStateMuniInterestCents: 0,
      inStateExemptInterestCents: 0,
      taxableIntCents: 0,
      taxableDivCents: 0,
      muniInterestWarnings: [],
    };
  }
  const line = math ? math.line : (cents: number) => cents;
  const intSplits = input.form1099Ints.map((form) => split1099Int(form, rule, input.taxYear));
  const divSplits = input.form1099Divs.map((form) => split1099Div(form, rule, input.taxYear));
  const taxableIntCents = line(sumSafeCents(intSplits.map((s) => s.taxableCents)));
  const taxableDivCents = line(sumSafeCents(divSplits.map((s) => s.taxableCents)));
  const outOfStateMuniInterestCents = line(sumSafeCents([taxableIntCents, taxableDivCents]));
  const inStateExemptInterestCents = line(sumSafeCents([...intSplits.map((s) => s.exemptCents), ...divSplits.map((s) => s.exemptCents)]));
  const hasUnlabeledInt = intSplits.some((s) => s.unlabeled);
  const hasUnlabeledDiv = divSplits.some((s) => s.unlabeled);
  const name = stateName(rule.state);
  const muniInterestWarnings: EngineWarning[] = [
    ...(hasUnlabeledInt || hasUnlabeledDiv ? [buildUnlabeledWarning(rule, hasUnlabeledInt, hasUnlabeledDiv)] : []),
    ...(divSplits.some((s) => s.territoryFundDisallowed)
      ? [
          {
            code: "STATE_MUNI_TERRITORY_FUND_DISALLOWED" as const,
            message: `${name} disallows state tax exemptions for Puerto Rico and other U.S. territory municipal obligations held indirectly through a mutual fund (only direct holdings on Form 1099-INT qualify); all Form 1099-DIV exempt-interest dividends were included in ${name} taxable income.`,
          },
        ]
      : []),
    ...(rule.minFundAssetPercent !== undefined && divSplits.some((s) => s.thresholdNotMet)
      ? [
          {
            code: "STATE_MUNI_FUND_THRESHOLD_NOT_MET" as const,
            message: `${name} requires a municipal bond mutual fund to hold at least ${rule.minFundAssetPercent}% in qualifying ${name}-exempt obligations; municipal dividend exclusions were disallowed for funds below ${rule.minFundAssetPercent}%.`,
          },
        ]
      : []),
    ...(rule.minFundAssetPercent !== undefined && divSplits.some((s) => s.thresholdUnverified)
      ? [
          {
            code: "STATE_MUNI_FUND_THRESHOLD_UNVERIFIED" as const,
            message: `${name} requires a municipal bond mutual fund to hold at least ${rule.minFundAssetPercent}% in qualifying ${name}-exempt obligations; set inStateMuniAssetPercent on Form 1099-DIV to confirm eligibility.`,
          },
        ]
      : []),
  ];
  return { outOfStateMuniInterestCents, inStateExemptInterestCents, taxableIntCents, taxableDivCents, muniInterestWarnings };
}

export function outOfStateMuniInterestCents(input: MuniInterestInput, state: FilingStateCode, math?: Pick<LineMath, "line">): number {
  return stateMuniInterestSummary(input, state, math).outOfStateMuniInterestCents;
}

export function inStateExemptInterestCents(input: MuniInterestInput, state: FilingStateCode, math?: Pick<LineMath, "line">): number {
  return stateMuniInterestSummary(input, state, math).inStateExemptInterestCents;
}

export function muniInterestWarnings(input: MuniInterestInput, state: FilingStateCode): EngineWarning[] {
  return stateMuniInterestSummary(input, state).muniInterestWarnings;
}

interface MuniAmtOverlapInput {
  readonly form1099Ints: ReadonlyArray<
    Pick<Form1099Int, "box8TaxExemptInterestCents" | "box9PrivateActivityBondInterestCents" | "state" | "bondIssuerState">
  >;
  readonly form1099Divs: ReadonlyArray<
    Pick<
      Form1099Div,
      | "exemptInterestDividendsCents"
      | "inStateExemptInterestDividendsCents"
      | "usTerritoryExemptInterestDividendsCents"
      | "inStateMuniAssetPercent"
      | "box13SpecifiedPrivateActivityBondInterestCents"
      | "state"
    >
  >;
}

export function stateMuniAmtOverlapCents(
  input: MuniAmtOverlapInput,
  state: FilingStateCode,
  federalPabCents: number,
  math: Pick<LineMath, "line">,
): number {
  if (federalPabCents <= 0) return 0;
  const overlap = sumSafeCents([
    ...input.form1099Ints.map((form) =>
      Math.min(
        form.box9PrivateActivityBondInterestCents ?? 0,
        stateMuniInterestSummary({ form1099Ints: [form], form1099Divs: [] }, state).taxableIntCents,
      ),
    ),
    ...input.form1099Divs.map((form) =>
      Math.min(
        form.box13SpecifiedPrivateActivityBondInterestCents,
        stateMuniInterestSummary({ form1099Ints: [], form1099Divs: [form] }, state).taxableDivCents,
      ),
    ),
  ]);
  return Math.min(federalPabCents, math.line(overlap));
}
