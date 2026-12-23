import { sumSafeCents } from "../tax/core/money.js";

export class CentTotal {
  length = 0;
  value = 0;
  private low = 0;
  private high = 0;

  push(amount: number): void {
    this.value = sumSafeCents([this.value, amount]);
    this.low = Math.min(this.low, this.value);
    this.high = Math.max(this.high, this.value);
    this.length++;
  }

  after(base: number): number {
    sumSafeCents([base, this.low]);
    sumSafeCents([base, this.high]);
    return sumSafeCents([base, this.value]);
  }
}
