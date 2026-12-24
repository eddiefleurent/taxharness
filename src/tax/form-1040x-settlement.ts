import { roundToWholeDollarsCents, sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";

type SettlementLines = Record<"11" | "12" | "13" | "14" | "15", number>;

interface Form1040XSettlement {
  paidCents: number;
  overpaymentCents: number;
  seventeen: number;
  nineteen: number;
  net: number;
}

export function computeForm1040XSettlement(
  paidInput: number,
  overpaymentInput: number,
  lines: SettlementLines,
  roundingMode: TaxReturnInput["roundingMode"],
): Form1040XSettlement {
  const roundForSettlement = (cents: number) => (roundingMode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents);
  const paidCents = roundForSettlement(paidInput);
  const overpaymentCents = roundForSettlement(overpaymentInput);
  const seventeen = sumSafeCents([
    roundForSettlement(lines["12"]),
    roundForSettlement(lines["13"]),
    roundForSettlement(lines["14"]),
    roundForSettlement(lines["15"]),
    paidCents,
  ]);
  const nineteen = sumSafeCents([seventeen, -overpaymentCents]);
  const net = sumSafeCents([nineteen, -roundForSettlement(lines["11"])]);
  return { paidCents, overpaymentCents, seventeen, nineteen, net };
}
