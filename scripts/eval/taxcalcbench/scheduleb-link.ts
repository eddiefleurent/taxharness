import { type TaxReturnInput, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import type { Fields } from "./fields.js";

export type ScheduleBRawOwner = "primary" | "spouse" | "joint";

export interface ScheduleBOwners {
  intOwners: readonly (ScheduleBRawOwner | undefined)[];
  divOwners: readonly (ScheduleBRawOwner | undefined)[];
  capitalLotOwners: readonly (ScheduleBRawOwner | undefined)[];
  capitalLotFileOwners?: readonly (ScheduleBRawOwner | undefined)[];
  capitalLotRowOwners?: readonly (ScheduleBRawOwner | undefined)[];
}

function rawOwner(value: unknown): ScheduleBRawOwner | undefined {
  if (value === "spouse") return "spouse";
  if (value === "joint") return "joint";
  if (value === "taxpayer" || value === "primary") return "primary";
  return undefined;
}

export function scheduleBOwners(data: Fields): ScheduleBOwners {
  const scheduleB = data.value("irs1040_scheduleb") === undefined ? undefined : data.group("irs1040_scheduleb");
  const intOwners = (scheduleB?.list("irs1099_int") ?? []).map((row) => rawOwner(row.value("interest_1099int_who_applies_to")));
  const divOwners = (scheduleB?.list("irs1099_div") ?? []).map((row) => rawOwner(row.value("dividend_1099div_who_applies_to")));
  const capitalLotFileOwners: (ScheduleBRawOwner | undefined)[] = [];
  const capitalLotRowOwners: (ScheduleBRawOwner | undefined)[] = [];
  if (data.value("irs8949") !== undefined) {
    for (const group of data.group("irs8949").list("irs1099_b_grp")) {
      const owner = rawOwner(group.value("who_applies_to"));
      capitalLotFileOwners.push(owner);
      const nested = group.list("irs1099_b");
      if (nested.length === 0) capitalLotRowOwners.push(owner);
      for (const row of nested) {
        row.value("reporting_method_input");
        capitalLotRowOwners.push(owner);
      }
    }
  }
  return { intOwners, divOwners, capitalLotOwners: capitalLotRowOwners, capitalLotFileOwners, capitalLotRowOwners };
}

function fileOrdinal(id: string, filenames: readonly string[], pattern: RegExp): number | undefined {
  const match = /^native-(?:sale-)?(\d+)-/.exec(id);
  if (!match) return undefined;
  const index = Number(match[1]) - 1;
  const filename = filenames[index];
  if (!filename || !pattern.test(filename)) return undefined;
  return filenames.slice(0, index + 1).filter((file) => pattern.test(file)).length - 1;
}

function ownerAt(
  id: string,
  position: number,
  filenames: readonly string[],
  pattern: RegExp,
  owners: readonly (ScheduleBRawOwner | undefined)[],
): ScheduleBRawOwner | undefined {
  const ordinal = fileOrdinal(id, filenames, pattern);
  return owners[ordinal ?? position];
}

function capitalLotOwnerAt(
  id: string,
  position: number,
  filenames: readonly string[],
  owners: ScheduleBOwners,
): ScheduleBRawOwner | undefined {
  const ordinal = fileOrdinal(id, filenames, /1099b/i);
  if (ordinal !== undefined) return (owners.capitalLotFileOwners ?? owners.capitalLotOwners)[ordinal];
  return (owners.capitalLotRowOwners ?? owners.capitalLotOwners)[position];
}

export function applyScheduleBOwners(input: TaxReturnInput, filenames: readonly string[], owners: ScheduleBOwners): TaxReturnInput {
  const sortedFiles = [...filenames].sort();
  let intPosition = 0;
  const form1099Ints = input.form1099Ints.map((form) => {
    if (form.id.startsWith("oid-")) return form;
    const owner = ownerAt(form.id, intPosition, sortedFiles, /1099int/i, owners.intOwners);
    intPosition += 1;
    return owner ? { ...form, owner } : form;
  });
  const form1099Divs = input.form1099Divs.map((form, index) => {
    const owner = ownerAt(form.id, index, sortedFiles, /1099div/i, owners.divOwners);
    return owner ? { ...form, owner } : form;
  });
  const capitalLots = input.capitalLots.map((lot, index) => {
    const owner = capitalLotOwnerAt(lot.id, index, sortedFiles, owners);
    return owner ? { ...lot, owner } : lot;
  });
  return TaxReturnInputSchema.parse({ ...input, form1099Ints, form1099Divs, capitalLots });
}
