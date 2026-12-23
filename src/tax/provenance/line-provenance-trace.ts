import { sumSafeCents } from "../core/money.js";
import type { LineProvenance, ProvenanceAssumption, ProvenanceFact, ProvenanceStep } from "./line-provenance-types.js";

export class LineTrace {
  private readonly facts: ProvenanceFact[] = [];
  private readonly assumptions: ProvenanceAssumption[] = [];
  private readonly derivation: ProvenanceStep[] = [];

  constructor(
    private readonly scope: string,
    readonly form: string,
    readonly line: string,
    readonly label: string,
  ) {}

  private id(kind: "g" | "a" | "s", key: string): string {
    return `${this.scope}.${this.line}:${kind}:${key}`;
  }

  fact(key: string, label: string, source: string, amountCents?: number, summary?: string): string {
    const id = this.id("g", key);
    this.facts.push({ id, label, source, ...(amountCents !== undefined && { amountCents }), ...(summary !== undefined && { summary }) });
    return id;
  }

  assume(key: string, statement: string, reason: string, amountCents?: number): string {
    const id = this.id("a", key);
    this.assumptions.push({ id, statement, reason, ...(amountCents !== undefined && { amountCents }) });
    return id;
  }

  step(key: string, ruleId: string, citation: string, statement: string, from: readonly string[], amountCents: number): string {
    const id = this.id("s", key);
    this.derivation.push({ id, ruleId, citation, statement, from: [...from], amountCents });
    return id;
  }

  component(
    key: string,
    spec: { ruleId: string; citation: string; statement: string; zeroStatement: string; zeroReason: string },
    from: readonly string[],
    amountCents: number,
  ): string {
    return amountCents === 0
      ? this.assume(key, spec.zeroStatement, spec.zeroReason, 0)
      : this.step(key, spec.ruleId, spec.citation, spec.statement, from, amountCents);
  }

  total(key: string, ruleId: string, citation: string, statement: string, parts: readonly { id: string; amountCents: number }[]): string {
    return this.step(
      key,
      ruleId,
      citation,
      statement,
      parts.map((p) => p.id),
      sumSafeCents(parts.map((p) => p.amountCents)),
    );
  }

  build(): LineProvenance {
    const last = this.derivation.at(-1);
    if (!last) throw new Error(`Line ${this.form} ${this.line} has no derivation steps`);
    return {
      form: this.form,
      line: this.line,
      label: this.label,
      amountCents: last.amountCents,
      given: this.facts,
      assumed: this.assumptions,
      steps: this.derivation,
    };
  }
}
