import { printedInterval, signedIntervalSumContainsZero } from "../../src/ai/native-pdf/native-pdf-crossfoot.ts";
import { crossfootBoxes } from "../../src/pipeline/crossfoot.ts";
import { dedupeExtractedRecords, form1099DivDedupKey, form1099IntDedupKey, form1099RDedupKey } from "../../src/pipeline/dedupe.ts";
import { dedupeBy, form1098EDedupKey } from "../../src/pipeline/dedupe-info-returns.ts";
import { reconcileVerifiedExtractedLots } from "../../src/pipeline/dedupe-lots.ts";
import { buildCapitalLotContext } from "../../src/tax/capital-lot-context.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { sumSafeCents } from "../../src/tax/core/money.ts";
import { Form1098ESchema, Form1099DivSchema, Form1099IntSchema, Form1099RSchema, ScheduleEPropertyInputSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { assignWalletBasis, isMissingBasisDisposal } from "../../src/tax/crypto-1099da-lots.ts";
import { disabilityPensionEarnedIncomeCents, disabilityPensionReview } from "../../src/tax/disability-retirement.ts";
import { fixedEquityLot, reconcileEquityComp } from "../../src/tax/equity-comp-reconciler.ts";
import { reconcileForm1099DA } from "../../src/tax/form-1099-da-reconcile.ts";
import { applyScheduleEDepreciation } from "../../src/tax/form-8582-depreciation.ts";
import { mergeForm8863 } from "../../src/tax/form-8863-merge.ts";
import { allocateForm8949Lots, exactLotColumns, partitionForm8949, roundColumnTotals, sumColumns } from "../../src/tax/form-8949-allocation.ts";
import { applyWashSaleChains, applyWashSaleChainsWithContext, washSaleChainSummary, withoutLossLots } from "../../src/tax/wash-sale-chains.ts";
import { analyzeCrossAccountWashSales } from "../../src/tax/wash-sale-ledger.ts";
import { createWashSaleChainBudget, proRata, takeReplacementUnits } from "../../src/tax/wash-sale-revisions.ts";
import { runPassThroughGains, runSection904j } from "./bun_sync_runner_gains.js";
import { runInternational } from "./bun_sync_runner_intl.js";
import { runScheduleK1 } from "./bun_sync_runner_k1.js";
import { runPassThrough } from "./bun_sync_runner_passthrough.js";
import { runRollover } from "./bun_sync_runner_rollover.js";
import { evalNonJointSpouse } from "./non_joint_spouse_sync.js";
import { boundedIndexes } from "./wash_index_sync.js";

function isoDay(day) {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

function budgetTake(c) {
  const holdings = [];
  const links = [];
  const build = ({ units, used = false, matches }) => {
    const piece = {
      units, proceedsCents: 0, costBasisCents: 0, esppCents: 0, reductionCents: 0, basisAddCents: 0,
      washedCents: 0, acquiredDay: 1, tacked: false, longHeld: false, used,
    };
    if (matches) {
      piece.allocation = {
        units, loss: units,
        matches: matches.map((child) => {
          const target = build(child);
          const holding = { ira: false, unused: 0, pieces: [target] };
          const link = { matchedMicroShares: child.units, disallowedLossCents: child.units, basisAdjustmentCents: child.units };
          holdings.push(holding);
          links.push(link);
          return { target, holding, link };
        }),
      };
    }
    return piece;
  };
  const root = { ira: false, unused: 0, pieces: c.pieces.map(build) };
  root.unused = root.pieces.reduce((sum, p) => sum + (p.used ? 0 : p.units), 0);
  holdings.push(root);
  const count = () => holdings.reduce((sum, h) => sum + h.pieces.length, 0);
  const before = { pieces: count(), links: links.length };
  const budget = { ...createWashSaleChainBudget(c.startPieces, c.maxPieces, c.maxLinks), links: c.startLinks };
  const taken = takeReplacementUnits(root, c.wanted, links, budget);
  return {
    taken: taken?.map((p) => p.units) ?? null,
    left: root.pieces.filter((p) => !p.used).map((p) => p.units),
    unused: root.unused,
    createdPieces: count() - before.pieces,
    createdLinks: links.length - before.links,
    pieces: budget.pieces,
    links: budget.links,
    truncated: budget.truncated,
  };
}

function budgetChain(c) {
  const row = (id, security, accountId, quantity, dateAcquired) => ({ id, broker: "P", accountId, description: security, symbol: security, quantity, dateAcquired });
  const sale = (id, security, dateSold) => ({
    ...row(id, security, "A", 1, "2025-01-02"), dateSold, source: "1099-b", term: "short", covered: true,
    proceedsCents: 1_000, costBasisCents: 1_000 + c.lossCents, washSaleDisallowedCents: 0,
  });
  const lots = [...Array.from({ length: c.losses }, (_, i) => sale(`x${i}`, "X", "2025-04-01")), sale("y", "Y", "2025-04-02")];
  const buys = [row("bx", "X", "B", c.losses, "2025-04-03"), row("by", "Y", "B", 1, "2025-04-03")];
  const chain = applyWashSaleChainsWithContext(buildCapitalLotContext(lots, buys), { maxPieces: c.maxPieces, maxLinks: c.maxLinks });
  const summary = washSaleChainSummary(chain);
  return {
    washed: chain.links.map((l) => l.lossLotId),
    disallowedCents: chain.appliedDisallowedCents,
    deferredCents: chain.deferredBasisCarryforwardCents,
    truncated: chain.truncated ?? null,
    summarized: summary !== undefined,
    summaryTruncated: summary?.truncated ?? null,
    filteredTruncated: withoutLossLots(chain, new Set(["x0"])).truncated ?? null,
  };
}

export function runReconcilers(extraForms) {
  const washSaleChains = (extraForms.washSaleChains ?? []).map((c) => boundedIndexes(() => {
    if (c.kind === "budget_defaults") return createWashSaleChainBudget(c.startPieces);
    if (c.kind === "budget_take") return budgetTake(c);
    if (c.kind === "budget_chain") return budgetChain(c);
    if (c.kind === "pro_rata_3lot") {
      const lossLot = {
        id: "loss-1", source: "1099-b", broker: "Schwab", accountId: "A-1", description: "ACME", symbol: "ACME",
        quantity: c.whole, term: "short", covered: true, dateAcquired: "2024-01-01", dateSold: "2025-05-01",
        proceedsCents: 1_000_000 - c.lossCents, costBasisCents: 1_000_000, washSaleDisallowedCents: 0,
      };
      const reps = [c.u1, c.u2, c.u3].flatMap((u, idx) =>
        u > 0
          ? [{
              id: `rep-${idx + 1}`, source: "1099-b", broker: "Fidelity", accountId: "B-2", description: "ACME", symbol: "ACME",
              quantity: u, term: "short", covered: true, dateAcquired: `2025-05-0${idx + 2}`, dateSold: "2025-09-01",
              proceedsCents: 500_000, costBasisCents: 400_000, washSaleDisallowedCents: 0,
            }]
          : [],
      );
      const chain = applyWashSaleChains([lossLot, ...reps]);
      const ledger = analyzeCrossAccountWashSales([lossLot, ...reps]);
      const disallowed = [0, 1, 2].map((idx) => chain.links.find((l) => l.replacementId === `rep-${idx + 1}`)?.disallowedLossCents ?? 0);
      const ledgerDis = [0, 1, 2].map((idx) => ledger.matches.find((m) => m.replacementLotId === `rep-${idx + 1}`)?.disallowedLossCents ?? 0);
      return { firstShare: proRata(c.lossCents, c.u1, c.whole), disallowed, ledgerDisallowed: ledgerDis, totalDisallowedCents: chain.appliedDisallowedCents };
    }
    if (c.kind === "eligibility") {
      const src = c.isCrypto ? "crypto" : "1099-b";
      const repSrc = c.repIsCrypto ? "crypto" : src;
      const lossMtm = Boolean(c.lossIsMarkToMarket ?? c.isMarkToMarket);
      const repMtm = Boolean(c.repIsMarkToMarket ?? c.isMarkToMarket);
      const lossLot = {
        id: "loss-1", source: src, broker: "Schwab", accountId: "A-1", description: "ACME", symbol: "ACME",
        quantity: 1, term: "short", covered: true, dateAcquired: isoDay(c.lossSoldDay - 50), dateSold: isoDay(c.lossSoldDay),
        proceedsCents: 40_000, costBasisCents: 100_000, washSaleDisallowedCents: 0,
        ...(lossMtm ? { isMarkToMarket: true } : {}),
      };
      if (c.repIsAcquisition) {
        const repAcq = {
          id: "acq-1", ...(c.repIsCrypto ? { source: "crypto" } : {}), broker: c.sameAccount ? "Schwab" : "Fidelity",
          accountId: c.sameAccount ? "A-1" : "B-2", description: "ACME", symbol: "ACME", quantity: 1, dateAcquired: isoDay(c.repAcqDay),
        };
        const chain = applyWashSaleChains([lossLot], [repAcq]);
        const ledger = analyzeCrossAccountWashSales([lossLot], [repAcq]);
        return { eligible: chain.links.length > 0, ledgerEligible: ledger.matches.length > 0 };
      }
      const repLot = {
        id: "rep-1", source: repSrc, broker: c.sameAccount ? "Schwab" : "Fidelity", accountId: c.sameAccount ? "A-1" : "B-2",
        description: "ACME", symbol: "ACME", quantity: 1, term: "short", covered: true,
        dateAcquired: isoDay(c.repAcqDay), ...(c.repSoldDay !== undefined ? { dateSold: isoDay(c.repSoldDay) } : {}),
        proceedsCents: 90_000, costBasisCents: 50_000, washSaleDisallowedCents: 0,
        ...(repMtm ? { isMarkToMarket: true } : {}),
      };
      const chain = applyWashSaleChains([lossLot, repLot]);
      const ledger = analyzeCrossAccountWashSales([lossLot, repLot]);
      return { eligible: chain.links.length > 0, ledgerEligible: ledger.matches.length > 0 };
    }
    const lossLot = {
      id: "loss-1", source: "1099-b", broker: "Schwab", accountId: "A-1", description: "ACME", symbol: "ACME",
      quantity: 1, term: "short", covered: true, dateAcquired: isoDay(c.pieceAcqDay), dateSold: isoDay(c.lossSoldDay),
      proceedsCents: 100_000 - c.disallowedCents, costBasisCents: 100_000, washSaleDisallowedCents: 0,
    };
    const repLot = {
      id: "rep-1", source: "1099-b", broker: "Fidelity", accountId: "B-2", accountType: c.repIra ? "Roth IRA" : "Taxable",
      description: "ACME", symbol: "ACME", quantity: 1, term: "short", covered: true,
      dateAcquired: isoDay(c.repAcqDay), dateSold: isoDay(c.repAcqDay + 50),
      proceedsCents: 120_000, costBasisCents: 100_000, washSaleDisallowedCents: 0,
    };
    const chain = applyWashSaleChains([lossLot, repLot]);
    const link = chain.links[0];
    const tackedDay = link.tackedAcquiredDate ? Math.round(Date.parse(link.tackedAcquiredDate) / 86_400_000) : c.repAcqDay - (c.lossSoldDay - c.pieceAcqDay);
    return {
      basisAddCents: link.basisAdjustmentCents,
      permanentDisallowedCents: chain.permanentIraDisallowedCents,
      tackedDay,
    };
  }));

  const crypto1099daLots = (extraForms.crypto1099daLots ?? []).map((c) => {
    if (c.kind === "missing_basis") {
      const lot = {
        id: "da-1", source: c.isCrypto ? "crypto" : "1099-b", broker: "Coinbase", description: "BTC", symbol: "BTC",
        term: "short", covered: c.covered, ...(c.reportedOn1099B != null ? { reportedOn1099B: c.reportedOn1099B } : {}), dateSold: "2025-05-01",
        proceedsCents: c.proceedsCents, costBasisCents: c.costBasisCents, washSaleDisallowedCents: 0,
        ...(c.hasBasisAcquisitionId ? { basisAcquisitionId: "acq-1" } : {}),
      };
      return { isMissingBasis: isMissingBasisDisposal(lot), listedAsMissingBasis: reconcileForm1099DA([lot]).missingBasisLots.length > 0 };
    }
    if (c.kind === "wallet_order") {
      const lot = {
        id: "disp-1", source: "crypto", broker: `W${c.dispWallet}`, accountId: "acct", description: "BTC", symbol: "BTC",
        quantity: c.dispUnits / 1_000_000, term: "short", covered: false, reportedOn1099B: true,
        dateSold: isoDay(c.dispSoldDay), proceedsCents: 1_000_000, costBasisCents: 0, washSaleDisallowedCents: 0,
      };
      const acqs = [
        { id: "acq-1", broker: `W${c.w1}`, accountId: "acct", description: "BTC", symbol: "BTC", dateAcquired: isoDay(c.d1), quantity: c.u1 / 1_000_000, costBasisCents: c.c1 },
        { id: "acq-2", broker: `W${c.w2}`, accountId: "acct", description: "BTC", symbol: "BTC", dateAcquired: isoDay(c.d2), quantity: c.u2 / 1_000_000, costBasisCents: c.c2 },
      ];
      const res = assignWalletBasis([lot], acqs, { method: c.method });
      const take1 = res.assignments.find((a) => a.acquisitionId === "acq-1")?.microUnits ?? 0;
      const take2 = res.assignments.find((a) => a.acquisitionId === "acq-2")?.microUnits ?? 0;
      const shortfall = res.shortfalls.reduce((s, x) => s + x.microUnits, 0);
      return { take1, take2, shortfall };
    }
    if (c.kind === "dust") {
      const dispUnits = 1_000_000 + c.needed;
      const lot = {
        id: "disp-1", source: "crypto", broker: "Coinbase", accountId: "acct", description: "BTC", symbol: "BTC",
        quantity: dispUnits / 1_000_000, term: "short", covered: false, reportedOn1099B: true,
        dateSold: "2025-05-01", proceedsCents: 1_000_000, costBasisCents: 0, washSaleDisallowedCents: 0,
      };
      const acqs = c.hasLastInventory
        ? [{ id: "acq-1", broker: "Coinbase", accountId: "acct", description: "BTC", symbol: "BTC", dateAcquired: "2025-01-01", quantity: 1, costBasisCents: 500_000 }]
        : [];
      const res = assignWalletBasis([lot], acqs);
      const assigned = res.assignments.reduce((s, a) => s + a.microUnits, 0);
      const shortfall = res.shortfalls.reduce((s, x) => s + x.microUnits, 0);
      return { absorbed: Math.max(0, assigned - 1_000_000), shortfall };
    }
    const acq = { id: "acq-1", broker: "Coinbase", accountId: "acct", description: "BTC", symbol: "BTC", dateAcquired: "2025-01-01", quantity: c.wholeUnits, costBasisCents: c.costCents };
    const lots = [
      { id: "d1", source: "crypto", broker: "Coinbase", accountId: "acct", description: "BTC", symbol: "BTC", quantity: c.take1, term: "short", covered: false, reportedOn1099B: true, dateSold: "2025-05-01", proceedsCents: 500_000, costBasisCents: 0, washSaleDisallowedCents: 0 },
      { id: "d2", source: "crypto", broker: "Coinbase", accountId: "acct", description: "BTC", symbol: "BTC", quantity: c.take2, term: "short", covered: false, reportedOn1099B: true, dateSold: "2025-05-02", proceedsCents: 500_000, costBasisCents: 0, washSaleDisallowedCents: 0 },
    ];
    const res = assignWalletBasis(lots, [acq]);
    const b1 = res.assignments.find((a) => a.disposalId === "d1")?.costBasisCents ?? 0;
    const b2 = res.assignments.find((a) => a.disposalId === "d2")?.costBasisCents ?? 0;
    const remaining = res.remaining[0]?.costBasisCents ?? 0;
    return { b1, b2, remaining };
  });

  const equityCompReconciler = (extraForms.equityCompReconciler ?? []).map((c) => {
    if (c.kind === "lot") {
      const lot = {
        id: "eq-1", source: "1099-b", broker: "ETrade", description: "ACME", symbol: "ACME",
        term: c.qualifying ? "long" : "short", covered: true,
        dateAcquired: c.qualifying ? "2023-01-10" : "2025-01-10", dateSold: "2025-06-01",
        proceedsCents: c.proceedsCents, costBasisCents: c.reportedBasisCents, washSaleDisallowedCents: 0,
      };
      const fact = {
        id: "f-1", lotId: "eq-1", plan: c.plan,
        grantDate: c.qualifying ? "2022-01-01" : "2024-06-01",
        acquiredDate: lot.dateAcquired,
        actualCostCents: c.actualCostCents,
        ...(c.acquisitionFmvCents !== undefined ? { acquisitionFmvCents: c.acquisitionFmvCents } : {}),
        ...(c.grantFmvCents !== undefined ? { grantFmvCents: c.grantFmvCents } : {}),
        ...(c.grantDateOptionPriceCents !== undefined ? { grantDateOptionPriceCents: c.grantDateOptionPriceCents } : {}),
        ...(c.section83iElectionDate !== undefined ? { section83iElectionDate: c.section83iElectionDate } : {}),
        ...(c.section83iInclusionDate !== undefined ? { section83iInclusionDate: c.section83iInclusionDate } : {}),
      };
      const rec = reconcileEquityComp({ capitalLots: [lot], equityCompFacts: [fact], w2s: [] });
      const entry = rec.lots[0];
      const fixed = fixedEquityLot(lot, entry);
      return {
        ordinaryIncomeCents: entry.ordinaryIncomeCents,
        correctBasisCents: entry.correctBasisCents,
        neededAdjustmentCents: entry.neededAdjustmentCents,
        adjustedGainCents: entry.adjustedGainCents,
        esppOrdinaryIncomeCents: fixed.esppOrdinaryIncomeCents ?? 0,
        basisReductionCents: fixed.basisReductionCents ?? 0,
      };
    }
    const mkLot = (id, owner, fmv) => ({
      id, source: "1099-b", broker: "ETrade", description: "ACME", symbol: "ACME",
      ...(owner !== "unknown" ? { owner } : {}),
      term: "short", covered: true, dateAcquired: "2025-01-10", dateSold: "2025-06-01",
      proceedsCents: fmv, costBasisCents: 0, washSaleDisallowedCents: 0,
    });
    const mkFact = (id, lotId, fmv) => ({ id, lotId, plan: "rsu", acquiredDate: "2025-01-10", actualCostCents: 0, acquisitionFmvCents: fmv });
    const rec = reconcileEquityComp({
      capitalLots: [mkLot("lp", "primary", c.incPrimary), mkLot("ls", "spouse", c.incSpouse), mkLot("lu", "unknown", c.incUnknown)],
      equityCompFacts: [mkFact("fp", "lp", c.incPrimary), mkFact("fs", "ls", c.incSpouse), mkFact("fu", "lu", c.incUnknown)],
      w2s: [
        { id: "wp", employer: "E", owner: "primary", box1WagesCents: c.evPrimary, box2FedWithheldCents: 0, box14Items: [{ code: "RSU", amountCents: c.evPrimary }] },
        { id: "ws", employer: "E", owner: "spouse", box1WagesCents: c.evSpouse, box2FedWithheldCents: 0, box14Items: [{ code: "RSU", amountCents: c.evSpouse }] },
      ],
    });
    return { shortfallCents: rec.w2ShortfallCents.rsu };
  });

  const form8949Pages = (c) => {
    const lots = [["short", true], ["long", false]].flatMap(([term, covered]) =>
      Array.from({ length: c[term] }, (_, idx) => ({ id: `${term}-${idx}`, source: "1099-b", broker: "B", description: "D", term, covered, proceedsCents: 100 * (idx + 1), costBasisCents: 50 })));
    const out = partitionForm8949(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", capitalLots: lots }), c.mode);
    const page = ({ box, entries, totals }) => ({ box, lots: entries.map((entry) => Number(entry.lot.id.split("-")[1])), proceedsCents: totals.proceedsCents });
    return { overflow: out.overflow, short: out.short.map(page), long: out.long.map(page) };
  };
  const form8949Allocation = (extraForms.form8949Allocation ?? []).map((c) => {
    if (!c.lots) return form8949Pages(c);
    const lots = c.lots.map((l, idx) => ({
      id: `l-${idx}`, source: c.source ?? "1099-b", broker: "Schwab", description: "ACME", symbol: "ACME",
      term: c.term ?? "short", covered: c.covered ?? true, proceedsCents: l.proceedsCents, costBasisCents: l.costBasisCents,
      washSaleDisallowedCents: l.washSaleDisallowedCents ?? 0, adjustmentCents: l.adjustmentCents, adjustmentCode: l.adjustmentCode ?? "B",
    }));
    const rows = allocateForm8949Lots(lots, c.mode).map((entry) => entry.amount);
    return { rows, totals: roundColumnTotals(sumColumns(lots.map(exactLotColumns)), c.mode) };
  });

  const pipelineCrossfoot = (extraForms.pipelineCrossfoot ?? []).map((c) => {
    if (c.kind === "dominance") {
      let page = {};
      if (c.form === "w2")
        page = {
          w2s: [
            {
              voided: c.voided,
              box1WagesCents: c.box1,
              box2FedWithheldCents: c.box2,
              ...(c.states ? { states: c.states.map((s) => ({ box16StateWagesCents: s.box16, box17StateWithheldCents: s.box17 })) } : {}),
              ...(c.locals ? { locals: c.locals.map((l) => ({ box18LocalWagesCents: l.box18, box19LocalWithheldCents: l.box19 })) } : {}),
            },
          ],
        };
      else if (c.form === "1099r") page = { form1099Rs: [{ voided: c.voided, box1GrossDistributionCents: c.box1, box2aTaxableAmountCents: c.box2a, box4FedWithheldCents: c.box4 }] };
      else if (c.form === "1099div") page = { form1099Divs: [{ voided: c.voided, box1aOrdinaryDividendsCents: c.box1a, box1bQualifiedDividendsCents: c.box1b, box2aCapitalGainDistributionsCents: c.box2a, box3NondividendDistributionsCents: c.box3, box12ExemptInterestDividendsCents: c.box12, box4FedWithheldCents: c.box4 }] };
      else page = { form1099Ints: [{ voided: c.voided, box1InterestCents: c.box1, box3UsTreasuryInterestCents: c.box3, box8TaxExemptInterestCents: c.box8, box4FedWithheldCents: c.box4 }] };
      return { findingCount: crossfootBoxes(page).length };
    }
    if (c.kind === "interval") {
      return { interval: printedInterval(c.value, c.rounded, c.nonnegative) };
    }
    return { containsZero: signedIntervalSumContainsZero(c.terms) };
  });

  const pipelineDedupeLots = (extraForms.pipelineDedupeLots ?? []).map((c) => {
    const ownerName = (o) => (o === 1 ? "primary" : "spouse");
    const mk = (prefix, spec, idx) => ({
      id: `${prefix}-${idx}`, source: "1099-b", broker: "Schwab",
      accountId: spec.verified ? "ACCT-12345678" : "xxxx1234",
      description: `LOT-${spec.key}`, symbol: `S${spec.key}`, term: "short", covered: true,
      dateAcquired: "2025-01-01", dateSold: "2025-05-01",
      proceedsCents: 100_000 * spec.key, costBasisCents: 90_000 * spec.key, washSaleDisallowedCents: 0,
      owner: ownerName(spec.owner),
    });
    const ext = c.extracted.map((s, i) => mk("e", s, i));
    const st = c.structured.map((s, i) => mk("s", s, i));
    const res = reconcileVerifiedExtractedLots(ext, st);
    const keptIds = new Set(res.kept.map((l) => l.id));
    return {
      dropped: res.dropped,
      kept: res.kept.length,
      droppedFlags: ext.map((l) => !keptIds.has(l.id)),
    };
  });

  const disabilityRetirement = (extraForms.disabilityRetirement ?? []).map((c) => {
    if (c.kind === "earned") {
      const form1099Rs = c.rows.map((r, i) => ({
        ...Form1099RSchema.parse({
          id: `dr-${i}`,
          payer: "Plan",
          owner: r.owner,
          box1GrossDistributionCents: r.taxableCents,
          box2aTaxableAmountCents: r.taxableCents,
          box7DistributionCode: "3",
          iraSepSimple: r.isIra,
          disabilityBeforeMinimumRetirementAge: r.disability,
        }),
        owner: r.owner,
      }));
      const earnedCents = disabilityPensionEarnedIncomeCents(
        { form1099Rs },
        { includesSpouseWages: c.includesSpouseWages },
        makeLineMath(c.mode),
        c.filterOwner,
      );
      return { earnedCents };
    }
    const row = Form1099RSchema.parse({
      id: "dr-rev",
      payer: "Plan",
      owner: c.owner,
      box1GrossDistributionCents: c.grossCents,
      box7DistributionCode: c.startsWithS ? "S" : c.startsWith3 ? "3" : "7",
      iraSepSimple: c.iraSepSimple,
      isRothConversion: c.isRothConversion,
      ...(c.flagUndefined ? {} : { disabilityBeforeMinimumRetirementAge: false }),
    });
    const review = disabilityPensionReview({
      ...(!c.yearUnknown && { taxYear: 2025 }),
      ...(!c.statusUnknown && { filingStatus: c.includesSpouseWages || c.survivingSpouse ? "mfj" : "single" }),
      qualifyingSurvivingSpouse: c.survivingSpouse,
      form1099Rs: [row],
    });
    return { flagged: review !== undefined };
  });

  const form8582Depreciation = (extraForms.form8582Depreciation ?? []).map((c) => {
    const props = c.props.map((p) =>
      ScheduleEPropertyInputSchema.parse({
        propertyType: p.isRoyalty ? "6" : "1",
        rentsReceivedCents: p.isRoyalty ? 0 : 1_000_000,
        royaltiesReceivedCents: p.isRoyalty ? 1_000_000 : 0,
        depreciationCents: p.depreciationCents,
        ...(p.isExcluded ? { fairRentalDays: 10, personalUseDays: 30 } : {}),
      }),
    );
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      scheduleEProperties: props,
    });
    const assets = [];
    if (c.linkedCents > 0) {
      assets.push({ activity: "scheduleE", activityIndex: c.linkedIdx, totalDepreciationCents: c.linkedCents });
    }
    if (c.unlinkedCents > 0) {
      assets.push({ activity: "scheduleE", totalDepreciationCents: c.unlinkedCents });
    }
    const form4562 = {
      assets,
      scheduleEDepreciationCents: sumSafeCents([c.linkedCents, c.unlinkedCents]),
    };
    const res = applyScheduleEDepreciation(input, form4562, 0);
    return {
      depreciation: (res.passiveInput.scheduleEProperties ?? []).map((p) => p.depreciationCents),
      additionalRentalCents: res.additionalRentalCents,
      hasWarning: res.warnings.length > 0,
    };
  });

  const form8863Merge = (extraForms.form8863Merge ?? []).map((c) => {
    const mkStudent = (id, spec) => {
      const nameField = spec.name > 0 ? { name: `Student ${spec.name}` } : {};
      const ssnField = spec.ssn > 0 ? { ssn: `000-00-000${spec.ssn}` } : {};
      const instField = { institution: `School ${spec.inst ?? 1}` };
      return {
        id,
        creditType: (spec.cred ?? 0) === 0 ? "aotc" : "llc",
        qualifiedExpensesCents: spec.exp ?? 400_000,
        meetsAotcEligibility: true,
        details:
          spec.order === 0
            ? { ...nameField, ...ssnField, ...instField }
            : { ...instField, ...ssnField, ...nameField },
      };
    };
    const baseInput =
      c.baseCount === 0
        ? undefined
        : {
            students: Array.from({ length: c.baseCount }, (_, idx) =>
              idx === 0 ? mkStudent("b-0", c.baseSample) : mkStudent(`b-${idx}`, { name: 100 + idx, ssn: 100 + idx, order: 0 }),
            ),
          };
    const incomingStudents = c.incoming.map((spec, idx) => mkStudent(`i-${idx}`, spec));
    let overflow = false;
    let duplicateWarning = false;
    let conflictWarning = false;
    const merged = mergeForm8863(
      baseInput,
      { students: incomingStudents },
      () => {
        overflow = true;
      },
      (message) => {
        if (message.includes("Kept multiple Form 8863 students")) duplicateWarning = true;
        if (message.includes("Skipped a conflicting Form 1098-T record")) conflictWarning = true;
      },
    );
    return { finalCount: merged?.students.length ?? 0, overflow, duplicateWarning, conflictWarning };
  });

  const pipelineDedupe = (extraForms.pipelineDedupe ?? []).map((c) => {
    if (c.kind === "1099r_pair") {
      const a = Form1099RSchema.parse({
        id: "r-a",
        payer: "Vanguard",
        box1GrossDistributionCents: 500_000,
        box7DistributionCode: "1",
        earlyDistributionException: false,
        qualifiedDisasterRecoveryDistribution: false,
        disabilityBeforeMinimumRetirementAge: false,
        ...(c.stateAPresent ? { state: "CA", stateWithheldCents: 10_000 } : {}),
      });
      const b = Form1099RSchema.parse({
        ...a,
        id: "r-b",
        ...(c.fedBaseEq ? {} : { box1GrossDistributionCents: 600_000 }),
        ...(c.excEq ? {} : { earlyDistributionException: true, earlyDistributionExceptionCode: "22" }),
        ...(c.disasterEq ? {} : { qualifiedDisasterRecoveryDistribution: true, disasterId: "DR-4800" }),
        ...(c.disabilityEq ? {} : { disabilityBeforeMinimumRetirementAge: true }),
        state: c.stateBPresent ? (c.stateEq && c.stateAPresent ? "CA" : "NY") : undefined,
        stateWithheldCents: c.stateBPresent ? (c.stateEq && c.stateAPresent ? 10_000 : 25_000) : undefined,
      });
      const docIds = new WeakMap();
      docIds.set(a, "doc-1");
      docIds.set(b, c.sameDoc ? "doc-1" : "doc-2");
      const res = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1099Rs: [a, b] }, undefined, undefined, undefined, docIds);
      return {
        dedupKeyEq: form1099RDedupKey(a) === form1099RDedupKey(b),
        kept: res.form1099Rs.length,
        dropped: res.duplicatesDropped,
      };
    }
    if (c.kind === "1099int_pair") {
      const a = Form1099IntSchema.parse({
        id: "int-a",
        payer: "Muni Bank",
        box1InterestCents: 0,
        box8TaxExemptInterestCents: 100_000,
        bondIssuerState: "CA",
        ...(c.stateAPresent ? { state: "CA", box17StateWithholdingCents: 5_000 } : {}),
      });
      const b = Form1099IntSchema.parse({
        ...a,
        id: "int-b",
        ...(c.fedBaseEq ? {} : { box8TaxExemptInterestCents: 200_000 }),
        bondIssuerState: c.bondIssuerStateEq ? "ca" : "NY",
        state: c.stateBPresent ? (c.stateEq && c.stateAPresent ? "CA" : "NY") : undefined,
        box17StateWithholdingCents: c.stateBPresent ? (c.stateEq && c.stateAPresent ? 5_000 : 12_000) : 0,
      });
      const docIds = new WeakMap();
      docIds.set(a, "doc-1");
      docIds.set(b, c.sameDoc ? "doc-1" : "doc-2");
      const res = dedupeExtractedRecords({ w2s: [], form1099Ints: [a, b], form1099Divs: [] }, undefined, undefined, undefined, docIds);
      return {
        dedupKeyEq: form1099IntDedupKey(a) === form1099IntDedupKey(b),
        kept: res.form1099Ints.length,
        dropped: res.duplicatesDropped,
      };
    }
    if (c.kind === "1099div_pair") {
      const a = Form1099DivSchema.parse({
        id: "div-a",
        payer: "Vanguard",
        box1aOrdinaryDividendsCents: 200_000,
        exemptInterestDividendsCents: 50_000,
        usTreasuryDividendCents: 100_000,
        ...(c.stateAPresent ? { state: "CA", box16StateWithholdingCents: 5_000 } : {}),
      });
      const b = Form1099DivSchema.parse({
        ...a,
        id: "div-b",
        ...(c.fedBaseEq ? {} : { box1aOrdinaryDividendsCents: 300_000 }),
        ...(c.inStateExemptEq ? {} : { inStateExemptInterestDividendsCents: 0 }),
        ...(c.usTerritoryExemptEq ? {} : { usTerritoryExemptInterestDividendsCents: 0 }),
        ...(c.inStateMuniPctEq ? {} : { inStateMuniAssetPercent: 0 }),
        ...(c.usTreasuryPctEq ? {} : { usTreasuryFundAssetPercent: 0 }),
        state: c.stateBPresent ? (c.stateEq && c.stateAPresent ? "CA" : "NY") : undefined,
        box16StateWithholdingCents: c.stateBPresent ? (c.stateEq && c.stateAPresent ? 5_000 : 12_000) : 0,
      });
      const docIds = new WeakMap();
      docIds.set(a, "doc-1");
      docIds.set(b, c.sameDoc ? "doc-1" : "doc-2");
      const res = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [a, b] }, undefined, undefined, undefined, docIds);
      return {
        dedupKeyEq: form1099DivDedupKey(a) === form1099DivDedupKey(b),
        kept: res.form1099Divs.length,
        dropped: res.duplicatesDropped,
      };
    }
    const identities = new WeakMap();
    const rows = c.rows.map((r, i) => {
      const rec = Form1098ESchema.parse({
        id: `e-${i}`,
        lenderName: `Lender ${r.key}`,
        box1StudentLoanInterestCents: 10_000 * r.key,
      });
      identities.set(rec, `id-${r.identity}`);
      return rec;
    });
    const out = dedupeBy(rows, form1098EDedupKey, identities);
    return { kept: out.length, dropped: rows.length - out.length };
  });

  return {
    washSaleChains,
    crypto1099daLots,
    equityCompReconciler,
    form8949Allocation,
    pipelineCrossfoot,
    pipelineDedupeLots,
    disabilityRetirement,
    form8582Depreciation,
    form8863Merge,
    pipelineDedupe,
    nonJointSpouse: (extraForms.nonJointSpouse ?? []).map(evalNonJointSpouse),
    ...runRollover(extraForms),
    ...runPassThrough(extraForms),
    ...runScheduleK1(extraForms),
    ...runPassThroughGains(extraForms),
    ...runSection904j(extraForms),
    ...runInternational(extraForms),
  };
}
