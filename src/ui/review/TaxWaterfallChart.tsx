import { useId, useState } from "react";
import type { Federal1040Result } from "../../tax/results.js";
import { formatCents, formatSignedCents } from "../shared/format-cents.js";
import { buildTaxWaterfall } from "./tax-waterfall.js";
import "./tax-waterfall.css";

export interface TaxWaterfallChartProps {
  federal: Federal1040Result;
  onInspect: (line: string, trigger: HTMLButtonElement, editor?: string) => boolean;
}

export default function TaxWaterfallChart({ federal, onInspect }: TaxWaterfallChartProps) {
  const id = useId();
  const [selected, setSelected] = useState<{ label: string; line: string; found: boolean } | null>(null);
  const sections = buildTaxWaterfall(federal);

  return (
    <section className="card tax-waterfall" aria-labelledby={id} data-testid="tax-waterfall">
      <h3 id={id}>Federal tax waterfall</h3>
      <p>
        Follow your income through tax, credits and payments. Select a bar to see the related Form 1040 calculation. Each section uses its
        own scale.
      </p>
      {sections.map(({ label, steps }) => {
        const endpoints = steps.flatMap(({ start, end }) => [start, end]);
        const minimum = Math.min(0, ...endpoints);
        const span = Math.max(0, ...endpoints) - minimum || 1;
        const x = (cents: number) => 1 + ((cents - minimum) / span) * 98;
        return (
          <section key={label} aria-label={label} className="tax-waterfall-stage">
            <h4>{label}</h4>
            <ul>
              {steps.map((step) => {
                const value =
                  step.tone === "total"
                    ? formatCents(step.line === "37" ? Math.abs(step.end) : step.end)
                    : formatSignedCents(step.end - step.start);
                const isSelected = selected?.label === step.label;
                return (
                  <li key={step.label}>
                    <button
                      type="button"
                      className={`tax-waterfall-step tax-waterfall-${step.tone}`}
                      aria-pressed={isSelected}
                      onClick={(event) => setSelected({ ...step, found: onInspect(step.line, event.currentTarget, step.editor) })}
                    >
                      <span>{step.label}</span>
                      <span className="tax-waterfall-value">{value}</span>
                      <svg viewBox="0 0 100 9" preserveAspectRatio="none" aria-hidden="true">
                        <line x1={x(0)} x2={x(0)} y1={0} y2={9} vectorEffect="non-scaling-stroke" />
                        <rect
                          x={Math.min(x(step.start), x(step.end))}
                          y={2}
                          width={Math.max(0.4, Math.abs(x(step.end) - x(step.start)))}
                          height={5}
                          rx={0.7}
                        />
                      </svg>
                    </button>
                    {isSelected && !selected.found && (
                      <div className="tax-waterfall-selection" role="status">
                        Form 1040 line {selected.line} details unavailable.
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
