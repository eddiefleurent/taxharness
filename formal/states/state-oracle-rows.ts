import type { LineMath } from "../../src/tax/core/line-math.js";
import type { StateResidency, TaxReturnInput, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { ApportionedStateReturn, StateFederalContext, StateModule, StateReturnResult } from "../../src/tax/core/state-types.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import type { calculateReturn, TaxCalculationResult } from "../../src/tax/engine.js";
import { calculateApportionedStateReturns, calculateSingleStateWithPtet } from "../../src/tax/states/client.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";

export function requireFirstStateReturn(result: ReturnType<typeof calculateReturn>) {
  const row = result.stateReturns?.[0];
  if (row === undefined) throw new Error("Expected stateReturns[0] to be present");
  return row;
}

export interface StateVariantRunner {
  readonly resident: TaxCalculationResult;
  readonly parsedBase: TaxReturnInput;
  readonly federalContext: StateFederalContext;
  readonly math: LineMath;
  single(overrides?: Partial<TaxReturnInput>): { state: StateReturnResult; federal: TaxCalculationResult["federal"] };
  apportion(partYearStates: readonly StateResidency[], overrides?: Partial<TaxReturnInput>): ApportionedStateReturn[];
  first(partYearStates: readonly StateResidency[], overrides?: Partial<TaxReturnInput>): ApportionedStateReturn;
}

const FEDERAL_STATE_SENSITIVE = new Set(["CA", "AK", "HI", "CO", "NY"]);

interface CachedFederalTemplate {
  readonly parsedTemplate: TaxReturnInput;
  readonly federalContext: StateFederalContext;
  readonly math: LineMath;
  readonly federal: TaxCalculationResult["federal"];
  readonly filingStatus: TaxCalculationResult["filingStatus"];
  readonly invariants: TaxCalculationResult["invariants"];
}

const federalTemplateCache = new Map<string, CachedFederalTemplate>();

function federalCacheKey(base: TaxReturnInputDraft): string | null {
  if (
    base.filingStatus === "mfs" ||
    base.state === undefined ||
    base.state === "none" ||
    FEDERAL_STATE_SENSITIVE.has(base.state) ||
    base.partYearStates !== undefined ||
    base.form1095As !== undefined ||
    base.form8962 !== undefined ||
    base.communityProperty !== undefined ||
    base.alaskaPermanentFundDividendsCents !== undefined
  ) {
    return null;
  }
  const w2s = base.w2s ?? [];
  if (w2s.some((w) => (w.state !== undefined && w.state !== base.state) || (w.box19LocalWithheldCents ?? 0) !== 0 || (w.localWithholdings?.length ?? 0) > 0)) {
    return null;
  }
  return JSON.stringify({
    ...base,
    state: "__STATE__",
    w2s: w2s.map((w) => (w.state === undefined ? w : { ...w, state: "__STATE__" })),
  });
}

export function createStateVariantRunner(base: TaxReturnInputDraft): StateVariantRunner {
  const cacheKey = federalCacheKey(base);
  const cached = cacheKey !== null ? federalTemplateCache.get(cacheKey) : undefined;

  let resident: TaxCalculationResult | undefined;
  let parsedBase: TaxReturnInput;
  let federalContext: StateFederalContext;
  let math: LineMath;

  if (cached !== undefined && base.state !== undefined && base.state !== "none") {
    const targetState = base.state;
    parsedBase = {
      ...cached.parsedTemplate,
      state: targetState,
      w2s: cached.parsedTemplate.w2s.map((w) => (w.state ? { ...w, state: targetState } : w)),
    };
    federalContext = cached.federalContext;
    math = cached.math;
  } else {
    let capturedInput: TaxReturnInput | undefined;
    let capturedFederal: StateFederalContext | undefined;
    let capturedMath: LineMath | undefined;

    resident = calculateReturnWithState(base, (code) => {
      const real = resolveSyncStateModule(code);
      if (real === undefined) return undefined;
      const wrapped: StateModule = {
        ...real,
        calculate(input, federal, m) {
          capturedInput = input;
          capturedFederal = federal;
          capturedMath = m;
          return real.calculate(input, federal, m);
        },
      };
      return wrapped;
    });

    if (capturedInput === undefined || capturedFederal === undefined || capturedMath === undefined) {
      throw new Error(`createStateVariantRunner requires a calculated base state, got ${String(base.state)}`);
    }
    parsedBase = capturedInput;
    federalContext = capturedFederal;
    math = capturedMath;

    if (cacheKey !== null) {
      federalTemplateCache.set(cacheKey, {
        parsedTemplate: parsedBase,
        federalContext,
        math,
        federal: resident.federal,
        filingStatus: resident.filingStatus,
        invariants: resident.invariants,
      });
    }
  }

  const getResident = (): TaxCalculationResult => {
    if (resident === undefined) {
      const { state } = calculateSingleStateWithPtet(parsedBase, federalContext, math, resolveSyncStateModule);
      if (cached === undefined) throw new Error("Missing cached federal template");
      resident = {
        filingStatus: cached.filingStatus,
        state,
        federal: cached.federal,
        invariants: cached.invariants,
        warnings: state.warnings,
      };
    }
    return resident;
  };

  return {
    get resident() {
      return getResident();
    },
    parsedBase,
    federalContext,
    math,
    single(overrides?: Partial<TaxReturnInput>) {
      const nextInput = overrides ? { ...parsedBase, ...overrides } : parsedBase;
      const { state } = calculateSingleStateWithPtet(nextInput, federalContext, math, resolveSyncStateModule);
      return { state, federal: cached !== undefined ? cached.federal : getResident().federal };
    },
    apportion(partYearStates: readonly StateResidency[], overrides?: Partial<TaxReturnInput>) {
      const list = [...partYearStates];
      const nextInput = overrides ? { ...parsedBase, ...overrides, partYearStates: list } : { ...parsedBase, partYearStates: list };
      return calculateApportionedStateReturns(nextInput, list, federalContext, math, resolveSyncStateModule).stateReturns;
    },
    first(partYearStates: readonly StateResidency[], overrides?: Partial<TaxReturnInput>) {
      const rows = this.apportion(partYearStates, overrides);
      const row = rows[0];
      if (row === undefined) throw new Error("Expected stateReturns[0] to be present");
      return row;
    },
  };
}
