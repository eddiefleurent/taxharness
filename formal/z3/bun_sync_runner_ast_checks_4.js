import { applyRevProc200514Coordination } from "../../src/tax/form-8824-section121.ts";
import { allocateWholeDollarsCents, formatUsd, rateToRational } from "../../src/tax/core/money.ts";

function assertRational(rate, num, den, label) {
  const actual = rateToRational(rate);
  if (actual.num !== num || actual.den !== den) {
    throw new RangeError(`${label}: expected {${num}, ${den}}, got {${actual.num}, ${actual.den}}`);
  }
}

function assertRevProc(input, expected, label) {
  const actual = applyRevProc200514Coordination(input);
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  if (actualJson !== expectedJson) {
    throw new RangeError(`${label}: expected ${expectedJson}, got ${actualJson}`);
  }
}

function assertAlloc(amounts, target, expected, label) {
  const actual = allocateWholeDollarsCents(amounts, target);
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  if (actualJson !== expectedJson) {
    throw new RangeError(`${label}: expected ${expectedJson}, got ${actualJson}`);
  }
}

export function runAstMutationChecks4() {
  assertRational(0.37, 37n, 100n, "rateToRational positive fraction");
  assertRational(-12.34, -1234n, 100n, "rateToRational negative fraction");
  assertRational(15, 15n, 1n, "rateToRational integer");
  assertRational(1e-21, 1n, 10n ** 21n, "rateToRational negative exponent");
  assertRational(1e21, 10n ** 21n, 1n, "rateToRational positive exponent");
  if (formatUsd(0) !== "$0.00") throw new RangeError(`formatUsd zero: got ${formatUsd(0)}`);
  if (formatUsd(1) !== "$0.01") throw new RangeError(`formatUsd one cent: got ${formatUsd(1)}`);
  if (formatUsd(-150) !== "-$1.50") throw new RangeError(`formatUsd negative: got ${formatUsd(-150)}`);
  assertAlloc([], 500, [], "allocWhole empty");
  assertAlloc([0, 0, 0], 0, [0, 0, 0], "allocWhole zeros");
  assertAlloc([149, 149], 298, [200, 100], "allocWhole positive tie");
  assertAlloc([101, 199], 300, [100, 200], "allocWhole descending rem");
  assertAlloc([199, 101], 300, [200, 100], "allocWhole original descending rem");
  assertAlloc([150, 150, 150], 500, [200, 200, 100], "allocWhole three way loop");
  assertAlloc([101, 100], 400, [300, 100], "allocWhole skip zero rem candidate");
  assertAlloc([1, 100], 300, [200, 100], "allocWhole nonzero remainder candidate");
  assertAlloc([-149, -149], -298, [-100, -200], "allocWhole negative tie");
  assertAlloc([100, 100], 0, [0, 0], "allocWhole all nonnegative subtract");
  assertAlloc([50, 150], 0, [0, 0], "allocWhole all nonnegative skip below dollar");
  assertAlloc([50, 50], -100, [-100, 0], "allocWhole fallback negative");
  assertAlloc([-149, -149], -500, [-300, -200], "allocWhole negative branch");
  assertAlloc([-101, -100], -200, [-100, -100], "allocWhole negative mixed rem");
  assertAlloc([150, 150], 100, [0, 100], "allocWhole negative tie order");
  assertAlloc([101, 199], 100, [0, 100], "allocWhole negative ascending rem");
  assertAlloc([-50, -150], 0, [100, -100], "allocWhole mixed sign");
  assertAlloc([-199, -101], -100, [-100, 0], "allocWhole mixed negative rem order");
  assertAlloc([151, 49], 300, [200, 100], "allocWhole positive distribution");
  assertAlloc([0, 50], 200, [0, 200], "allocWhole positive zero remainder");
  assertAlloc([1234, 5678, 9012], 20000, [2600, 7000, 10400], "allocWhole multi amount");
  assertAlloc([-1234, 5678, -9012], 0, [300, 7200, -7500], "allocWhole mixed multi");
  assertAlloc([99, 101, 202], 500, [100, 100, 300], "allocWhole positive mixed");
  assertAlloc([100, 200, 300], 400, [0, 100, 300], "allocWhole positive subtract");
  assertAlloc([-100, -200, -300], -400, [0, -100, -300], "allocWhole negative subtract");
  assertAlloc([149], 149, [100], "allocWhole single element");
  assertAlloc([-102, 199], 0, [-200, 200], "allocWhole negative rem plus boundary");
  assertAlloc([0, 0], 9900, [5000, 4900], "allocWhole large step count");
  assertAlloc([199, 101], 100, [100, 0], "allocWhole negative descending order");
  assertAlloc([0, 200], 0, [0, 0], "allocWhole repeated negative progress");
  assertAlloc([0, 200], -100, [-100, 0], "allocWhole fallback after progress");
  assertRevProc(
    {
      realizedGainOrLossCents: 1000,
      netBootReceivedCents: -5000,
      requestedRecaptureCents: 100,
      totalUnrecaptured1250Cents: -101,
      applicableSection121CapCents: 100,
      relinquishedBasisCents: -100,
      bootPaidCents: 100,
      liabilitiesAssumedCents: 5000,
      exchangeExpensesCents: 5000,
      cashBootReceivedCents: -100,
      liabilitiesRelievedCents: 101,
      isRealProperty: true,
    },
    { section121ExcludedGainCents: 100, recognizedGainCents: 0, deferredGainCents: 900, newBasisCents: 10099 },
    "revProc200514 coordination positive gain",
  );
  assertRevProc(
    {
      realizedGainOrLossCents: -100,
      netBootReceivedCents: -1000,
      requestedRecaptureCents: 100,
      totalUnrecaptured1250Cents: -1,
      applicableSection121CapCents: 5000,
      relinquishedBasisCents: 1,
      bootPaidCents: -5000,
      liabilitiesAssumedCents: 0,
      exchangeExpensesCents: 101,
      cashBootReceivedCents: -100,
      liabilitiesRelievedCents: 5000,
      isRealProperty: false,
    },
    { section121ExcludedGainCents: 0, recognizedGainCents: 0, deferredGainCents: 0, newBasisCents: -9798 },
    "revProc200514 coordination loss non-real property",
  );
  assertRevProc(
    {
      realizedGainOrLossCents: 100,
      netBootReceivedCents: 100,
      requestedRecaptureCents: 100,
      totalUnrecaptured1250Cents: -100,
      applicableSection121CapCents: -1000,
      relinquishedBasisCents: 0,
      bootPaidCents: -101,
      liabilitiesAssumedCents: -1,
      exchangeExpensesCents: 5000,
      cashBootReceivedCents: 1,
      liabilitiesRelievedCents: -1,
      isRealProperty: false,
    },
    { section121ExcludedGainCents: 0, recognizedGainCents: 100, deferredGainCents: 0, newBasisCents: 4998 },
    "revProc200514 coordination boot recognition",
  );
}
