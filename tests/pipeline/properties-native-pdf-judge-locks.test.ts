import { describe, expect, it } from "vitest";
import { parseNativeTranscription } from "../../src/ai/index.js";
import { diffNativePages, pickAgreedNativeRead } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { bank, employer, envelope, page } from "../helpers/native-pdf-run.js";

describe("judge cannot rewrite agreed data", () => {
  it("treats W-2 states [{}, CA] and [CA] as a dispute", () => {
    const ca = { box15State: "CA", box16StateWages: "100.00", box17StateWithheld: "10.00" };
    const rows = (states: object[]) => page({ w2s: [{ ...employer, states }] });
    expect(diffNativePages(rows([{}, ca]), rows([ca]))).toEqual(["w2s (printed amounts)"]);
    expect(diffNativePages(rows([ca, {}]), rows([ca]))).toEqual([]);
  });

  it("propagates degraded legibility when merging a richer degraded candidate into a clear one", () => {
    const partial = page({
      form1099Ints: [{ payerOrEmployerName: bank.payerOrEmployerName, box4FedWithheld: "3.00", box1Interest: "12.50" }],
    });
    const richer = parseNativeTranscription(
      JSON.stringify({ ...envelope, legibility: "degraded", form1099Ints: [{ ...bank, box1Interest: "12.50", box4FedWithheld: "3.00" }] }),
    ).page;
    expect(diffNativePages(partial, richer)).toEqual([]);
    expect(pickAgreedNativeRead(partial, richer).page.form1099Ints?.[0]?.accountLast4).toBe(bank.accountLast4);
    expect(pickAgreedNativeRead(partial, richer).page.legibility).toBe("degraded");
    expect(pickAgreedNativeRead(richer, partial).page.legibility).toBe("degraded");
  });
});

describe("structural judge guards", () => {
  it("disputes nested explicit zero against nonzero in either direction", () => {
    const read = (stateTaxWithheld: string) => page({ form1099Ints: [{ ...bank, states: [{ stateTaxWithheld }] }] });
    for (const [x, y] of [
      ["0.00", "100.00"],
      ["100.00", "0.00"],
    ] as const)
      expect(diffNativePages(read(x), read(y))).toEqual(["form1099Ints (printed amounts)"]);
  });
});
