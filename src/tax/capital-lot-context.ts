import type { CapitalAcquisition, CapitalLot } from "./core/schemas.js";
import { zip } from "./core/zip.js";
import { dayNumber } from "./holding-period.js";
import { isIraAccountType, SHARE_SCALE, shareUnits, washSaleSecurityKey } from "./wash-sale-ledger.js";

export interface ParsedCapitalLot {
  readonly lot: CapitalLot;
  readonly index: number;
  readonly acquiredDay: number | undefined;
  readonly soldDay: number | undefined;
  readonly units: number | undefined;
  readonly accountKey: string | undefined;
  readonly ledgerAccountKey: string | undefined;
  readonly securityKey: string;
  readonly isIra: boolean;
  readonly identified: boolean;
}

export interface ParsedCapitalAcquisition {
  readonly acquisition: CapitalAcquisition;
  readonly submittedId: string;
  readonly acquiredDay: number | undefined;
  readonly units: number | undefined;
  readonly accountKey: string | undefined;
  readonly ledgerAccountKey: string | undefined;
  readonly securityKey: string;
  readonly isIra: boolean;
  readonly identified: boolean;
}

interface ParsedSecurityGroup {
  readonly securityKey: string;
  readonly lots: ParsedCapitalLot[];
  readonly acquisitions: ParsedCapitalAcquisition[];
  readonly singleAccount: boolean;
  readonly singleLedgerAccount: boolean;
}

export interface CapitalLotContext {
  readonly rawLots: readonly CapitalLot[];
  readonly rawAcquisitions: readonly CapitalAcquisition[];
  readonly submittedAcquisitions: readonly CapitalAcquisition[];
  readonly lots: readonly ParsedCapitalLot[];
  readonly acquisitions: readonly ParsedCapitalAcquisition[];
  readonly lotIndexById: ReadonlyMap<string, number>;
  readonly singleAccount: boolean;
  readonly singleLedgerAccount: boolean;
  readonly hasCryptoLots: boolean;
  readonly securityGroups: ReadonlyMap<string, ParsedSecurityGroup>;
}

function parseAccountKeys(entry: { broker: string; accountId?: string | undefined }): {
  accountKey: string | undefined;
  ledgerAccountKey: string | undefined;
} {
  const rawBroker = entry.broker;
  const rawAccountId = entry.accountId;
  const trimmedBroker = rawBroker.trim();
  const trimmedAccountId = rawAccountId?.trim();
  const accountKey = trimmedBroker && trimmedAccountId ? `${trimmedBroker}\0${trimmedAccountId}` : undefined;
  if (!rawBroker || !rawAccountId) return { accountKey, ledgerAccountKey: undefined };
  if (rawBroker === trimmedBroker && rawAccountId === trimmedAccountId) {
    return { accountKey, ledgerAccountKey: accountKey };
  }
  return { accountKey, ledgerAccountKey: `${rawBroker}\0${rawAccountId}` };
}

interface MutableGroup {
  securityKey: string;
  lots: ParsedCapitalLot[];
  acquisitions: ParsedCapitalAcquisition[];
  firstAccount: string | undefined;
  singleAccount: boolean;
  firstLedgerAccount: string | undefined;
  singleLedgerAccount: boolean;
}

function recordAccount(group: MutableGroup, accountKey: string | undefined, ledgerAccountKey: string | undefined): void {
  if (accountKey === undefined) {
    group.singleAccount = false;
  } else if (group.firstAccount === undefined) {
    group.firstAccount = accountKey;
  } else if (group.firstAccount !== accountKey) {
    group.singleAccount = false;
  }
  if (ledgerAccountKey === undefined) {
    group.singleLedgerAccount = false;
  } else if (group.firstLedgerAccount === undefined) {
    group.firstLedgerAccount = ledgerAccountKey;
  } else if (group.firstLedgerAccount !== ledgerAccountKey) {
    group.singleLedgerAccount = false;
  }
}

function buildSecurityGroups(
  lots: readonly ParsedCapitalLot[],
  acquisitions: readonly ParsedCapitalAcquisition[],
): Map<string, ParsedSecurityGroup> {
  const mutable = new Map<string, MutableGroup>();
  const getGroup = (securityKey: string): MutableGroup => {
    let existing = mutable.get(securityKey);
    if (!existing) {
      existing = {
        securityKey,
        lots: [],
        acquisitions: [],
        firstAccount: undefined,
        singleAccount: true,
        firstLedgerAccount: undefined,
        singleLedgerAccount: true,
      };
      mutable.set(securityKey, existing);
    }
    return existing;
  };
  for (const parsed of lots) {
    if (parsed.lot.source === "crypto" || parsed.lot.isMarkToMarket === true) continue;
    const group = getGroup(parsed.securityKey);
    group.lots.push(parsed);
    recordAccount(group, parsed.accountKey, parsed.ledgerAccountKey);
  }
  for (const parsed of acquisitions) {
    if (parsed.acquisition.source === "crypto") continue;
    const group = getGroup(parsed.securityKey);
    group.acquisitions.push(parsed);
    recordAccount(group, parsed.accountKey, parsed.ledgerAccountKey);
  }
  const result = new Map<string, ParsedSecurityGroup>();
  for (const [key, g] of mutable) {
    result.set(key, {
      securityKey: g.securityKey,
      lots: g.lots,
      acquisitions: g.acquisitions,
      singleAccount: g.singleAccount && g.firstAccount !== undefined,
      singleLedgerAccount: g.singleLedgerAccount && g.firstLedgerAccount !== undefined,
    });
  }
  return result;
}

export function withOwnIds<T extends { id: string }>(records: readonly T[]): readonly T[] {
  const given = new Set(records.map((record) => record.id));
  if (given.size === records.length) return records;
  const copies = new Map<string, number>();
  return records.map((record) => {
    const seen = copies.get(record.id);
    if (seen === undefined) {
      copies.set(record.id, 1);
      return record;
    }
    let copy = seen + 1;
    while (given.has(`${record.id}#${copy}`)) copy++;
    copies.set(record.id, copy);
    return { ...record, id: `${record.id}#${copy}` };
  });
}

export function buildCapitalLotContext(
  givenLots: readonly CapitalLot[],
  submittedAcquisitions: readonly CapitalAcquisition[] = [],
): CapitalLotContext {
  const rawLots = withOwnIds(givenLots);
  const rawAcquisitions = withOwnIds(submittedAcquisitions);
  const lots: ParsedCapitalLot[] = new Array(rawLots.length);
  const acquisitions: ParsedCapitalAcquisition[] = new Array(rawAcquisitions.length);
  const lotIndexById = new Map<string, number>();
  let hasCryptoLots = false;
  let nonCryptoCount = 0;
  let firstAccount: string | undefined;
  let singleAccount = true;
  let firstLedgerAccount: string | undefined;
  let singleLedgerAccount = true;

  for (const [index, lot] of rawLots.entries()) {
    lotIndexById.set(lot.id, index);
    const { accountKey, ledgerAccountKey } = parseAccountKeys(lot);
    const parsed: ParsedCapitalLot = {
      lot,
      index,
      acquiredDay: dayNumber(lot.dateAcquired),
      soldDay: dayNumber(lot.dateSold),
      units: shareUnits(lot.quantity),
      accountKey,
      ledgerAccountKey,
      securityKey: washSaleSecurityKey(lot),
      isIra: isIraAccountType(lot.accountType),
      identified: Boolean(lot.cusip?.trim() || lot.symbol?.trim()),
    };
    lots[index] = parsed;
    if (lot.source === "crypto") {
      hasCryptoLots = true;
      continue;
    }
    if (lot.isMarkToMarket === true) continue;
    nonCryptoCount++;
    if (accountKey === undefined) {
      singleAccount = false;
    } else if (firstAccount === undefined) {
      firstAccount = accountKey;
    } else if (firstAccount !== accountKey) {
      singleAccount = false;
    }
    if (ledgerAccountKey === undefined) {
      singleLedgerAccount = false;
    } else if (firstLedgerAccount === undefined) {
      firstLedgerAccount = ledgerAccountKey;
    } else if (firstLedgerAccount !== ledgerAccountKey) {
      singleLedgerAccount = false;
    }
  }

  for (const [index, [acquisition, submitted]] of zip(rawAcquisitions, submittedAcquisitions).entries()) {
    const { accountKey, ledgerAccountKey } = parseAccountKeys(acquisition);
    const parsed: ParsedCapitalAcquisition = {
      acquisition,
      submittedId: submitted.id,
      acquiredDay: dayNumber(acquisition.dateAcquired),
      units: shareUnits(acquisition.quantity),
      accountKey,
      ledgerAccountKey,
      securityKey: washSaleSecurityKey(acquisition),
      isIra: isIraAccountType(acquisition.accountType),
      identified: Boolean(acquisition.cusip?.trim() || acquisition.symbol?.trim()),
    };
    acquisitions[index] = parsed;
    if (acquisition.source === "crypto") continue;
    nonCryptoCount++;
    if (accountKey === undefined) {
      singleAccount = false;
    } else if (firstAccount === undefined) {
      firstAccount = accountKey;
    } else if (firstAccount !== accountKey) {
      singleAccount = false;
    }
    if (ledgerAccountKey === undefined) {
      singleLedgerAccount = false;
    } else if (firstLedgerAccount === undefined) {
      firstLedgerAccount = ledgerAccountKey;
    } else if (firstLedgerAccount !== ledgerAccountKey) {
      singleLedgerAccount = false;
    }
  }

  const resolvedSingleAccount = nonCryptoCount === 0 || (singleAccount && firstAccount !== undefined);
  const resolvedSingleLedgerAccount = nonCryptoCount === 0 || (singleLedgerAccount && firstLedgerAccount !== undefined);
  let cachedGroups: ReadonlyMap<string, ParsedSecurityGroup> | undefined;

  return {
    rawLots,
    rawAcquisitions,
    submittedAcquisitions,
    lots,
    acquisitions,
    lotIndexById,
    singleAccount: resolvedSingleAccount,
    singleLedgerAccount: resolvedSingleLedgerAccount,
    hasCryptoLots,
    get securityGroups(): ReadonlyMap<string, ParsedSecurityGroup> {
      if (cachedGroups === undefined) cachedGroups = buildSecurityGroups(lots, acquisitions);
      return cachedGroups;
    },
  };
}

function parsedBuyKey(
  parsed: Pick<ParsedCapitalLot | ParsedCapitalAcquisition, "accountKey" | "acquiredDay" | "securityKey">,
): string | undefined {
  if (parsed.accountKey === undefined || parsed.acquiredDay === undefined) return undefined;
  return `${parsed.securityKey}\0${parsed.accountKey}\0${parsed.acquiredDay}`;
}

export function unsoldParsedBuys(
  lots: readonly ParsedCapitalLot[],
  acquisitions: readonly ParsedCapitalAcquisition[],
): ParsedCapitalAcquisition[] {
  if (acquisitions.length === 0) return [];
  const sold = new Map<string, number>();
  for (const parsed of lots) {
    const key = parsedBuyKey(parsed);
    if (key !== undefined && parsed.units !== undefined) sold.set(key, (sold.get(key) ?? 0) + parsed.units);
  }
  const out: ParsedCapitalAcquisition[] = [];
  for (const buy of acquisitions) {
    const key = parsedBuyKey(buy);
    if (key === undefined || buy.units === undefined) {
      out.push(buy);
      continue;
    }
    const taken = Math.min(sold.get(key) ?? 0, buy.units);
    sold.set(key, (sold.get(key) ?? 0) - taken);
    if (taken === buy.units) continue;
    if (taken === 0) {
      out.push(buy);
    } else {
      const remaining = buy.units - taken;
      const quantity = remaining / SHARE_SCALE;
      out.push({ ...buy, units: shareUnits(quantity), acquisition: { ...buy.acquisition, quantity } });
    }
  }
  return out;
}

export function computeWashSaleEligibleIds(context: CapitalLotContext): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const parsed of context.lots) {
    const { lot, units, accountKey, acquiredDay, soldDay, identified } = parsed;
    const chainable =
      lot.source !== "crypto" &&
      lot.isMarkToMarket !== true &&
      identified &&
      lot.washSaleDisallowedCents === 0 &&
      lot.adjustmentCents === undefined &&
      (lot.adjustmentCode === undefined || lot.adjustmentCode === "B") &&
      lot.isQsbs !== true;
    if (units && accountKey && acquiredDay !== undefined && soldDay !== undefined && acquiredDay <= soldDay && chainable) {
      ids.add(`lot:${lot.id}`);
    }
  }
  for (const buy of unsoldParsedBuys(context.lots, context.acquisitions)) {
    if (buy.acquisition.source === "crypto") continue;
    if (buy.units && buy.accountKey && buy.acquiredDay !== undefined && buy.identified) {
      ids.add(`acquisition:${buy.acquisition.id}`);
    }
  }
  return ids;
}
