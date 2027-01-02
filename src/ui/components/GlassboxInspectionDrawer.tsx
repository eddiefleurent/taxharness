import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { LineProvenance } from "../../tax/index.js";
import { traceRelations } from "../shared/form-preview-model.js";
import { formatCents } from "../shared/format-cents.js";
import { factEditTarget, lineEditTargets } from "../shared/provenance-edit-targets.js";
import { PaginatedFactList } from "./PaginatedFactList.js";
import { Button } from "./primitives.js";
import "./glassbox-drawer.css";

const MOBILE_MODAL_QUERY = "(max-width: 1023px)";
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function matchesMobileModal(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(MOBILE_MODAL_QUERY).matches;
}

function useIsMobileModal(): boolean {
  const [isMobileModal, setIsMobileModal] = useState(matchesMobileModal);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(MOBILE_MODAL_QUERY);
    setIsMobileModal(media.matches);
    const onChange = (event: MediaQueryListEvent) => setIsMobileModal(event.matches);
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }
    media.addListener(onChange);
    return () => media.removeListener(onChange);
  }, []);

  return isMobileModal;
}

function markSiblingsInert(drawer: HTMLElement, skipElement: Element | null): () => void {
  const modified: Element[] = [];
  let current: Element | null = drawer;
  while (current && current !== document.body && current.parentElement) {
    for (const sibling of Array.from(current.parentElement.children)) {
      if (sibling === current || sibling === skipElement || sibling.hasAttribute("inert")) continue;
      sibling.setAttribute("inert", "");
      modified.push(sibling);
    }
    current = current.parentElement;
  }
  return () => {
    for (const element of modified) element.removeAttribute("inert");
  };
}

interface GlassboxInspectionDrawerProps {
  trace: LineProvenance;
  allTraces: readonly LineProvenance[];
  fallbackEditor?: string | undefined;
  onClose: () => void;
  onSelectTrace: (trace: LineProvenance) => void;
  onEdit: (anchor: string) => void;
}

function lineEyebrow(trace: LineProvenance): string {
  const linePart = /^\d/.test(trace.line) ? `Line ${trace.line}` : trace.line;
  return `${trace.form} · ${linePart}`;
}

export function GlassboxInspectionDrawer({
  trace,
  allTraces,
  fallbackEditor,
  onClose,
  onSelectTrace,
  onEdit,
}: GlassboxInspectionDrawerProps) {
  const headingId = useId();
  const drawerRef = useRef<HTMLElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const isMobileModal = useIsMobileModal();

  useEffect(() => {
    const drawer = drawerRef.current;
    if (!drawer || drawer.closest("[inert]")) return;
    if (
      (isMobileModal || drawer.dataset.inspectedForm === trace.form) &&
      drawer.dataset.inspectedLine === trace.line &&
      !drawer.contains(document.activeElement)
    ) {
      (closeButtonRef.current ?? drawer).focus();
    }
  }, [trace.form, trace.line, isMobileModal]);

  useEffect(() => {
    if (!isMobileModal || !drawerRef.current) return;
    return markSiblingsInert(drawerRef.current, backdropRef.current);
  }, [isMobileModal]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const drawer = drawerRef.current;
      if (!drawer || drawer.closest("[inert]")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (!isMobileModal || event.key !== "Tab") return;
      const focusable = Array.from(drawer.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) {
        event.preventDefault();
        drawer.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      const outside = !drawer.contains(active);
      if (event.shiftKey && (active === first || active === drawer || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, isMobileModal]);

  const relations = useMemo(() => traceRelations(trace, allTraces), [trace, allTraces]);
  const primaryTargets = useMemo(() => lineEditTargets(trace, allTraces, fallbackEditor), [trace, allTraces, fallbackEditor]);
  const isTotalPayments = trace.form === "Form 1040" && trace.line === "33";
  const usingUpstreamFacts = trace.given.length === 0 && relations.facts.length > 0;
  const displayFacts = useMemo(() => {
    if (usingUpstreamFacts) return relations.facts;
    if (!isTotalPayments) return trace.given;
    const seen = new Set<string>();
    return [...trace.given, ...relations.facts].filter((fact) => {
      if (seen.has(fact.id)) return false;
      seen.add(fact.id);
      return true;
    });
  }, [isTotalPayments, relations.facts, trace.given, usingUpstreamFacts]);

  const drawerContent = (
    <>
      <div className="glassbox-drawer-header">
        <div className="glassbox-drawer-eyebrow-row">
          <p className="glassbox-drawer-eyebrow">{lineEyebrow(trace)}</p>
          <button
            ref={closeButtonRef}
            type="button"
            className="glassbox-drawer-close"
            aria-label="Close inspection drawer"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <h2 id={headingId} className="glassbox-drawer-title">
          {trace.label}
        </h2>
        <p className="glassbox-drawer-amount">{formatCents(trace.amountCents)}</p>
        {primaryTargets.length > 0 && (
          <div className="glassbox-drawer-actions">
            {primaryTargets.map((target) => (
              <Button key={target.anchor} variant="outline" size="sm" onClick={() => onEdit(target.anchor)}>
                {target.label}
              </Button>
            ))}
          </div>
        )}
      </div>

      <div className="glassbox-drawer-body">
        <section className="glassbox-drawer-section" aria-label="Given" data-section="given">
          <h3>Given</h3>
          {usingUpstreamFacts && <p className="glassbox-drawer-note">Source inputs from contributing lines</p>}
          {!usingUpstreamFacts && displayFacts.length > trace.given.length && (
            <p className="glassbox-drawer-note">Includes source inputs from contributing lines</p>
          )}
          {displayFacts.length === 0 ? (
            <p className="glassbox-drawer-empty">No document facts feed this line.</p>
          ) : (
            <PaginatedFactList
              items={displayFacts}
              getKey={(fact) => fact.id}
              className="glassbox-fact-list"
              dataSection="drawer-given"
              renderItem={(fact) => {
                const target = factEditTarget(fact);
                return (
                  <div className="glassbox-fact-row">
                    <span className="glassbox-fact-text">
                      {fact.label}
                      {fact.summary ? ` · ${fact.summary}` : ""}
                      {fact.amountCents !== undefined && (
                        <>
                          {" · "}
                          <span className="glassbox-fact-amount">{formatCents(fact.amountCents)}</span>
                        </>
                      )}
                    </span>
                    {target && (
                      <button type="button" className="glassbox-edit-link" aria-label={target.label} onClick={() => onEdit(target.anchor)}>
                        Edit
                      </button>
                    )}
                  </div>
                );
              }}
            />
          )}
        </section>

        <section className="glassbox-drawer-section" aria-label="Assuming" data-section="assumed">
          <h3>Assuming</h3>
          {trace.assumed.length === 0 ? (
            <p className="glassbox-drawer-empty">No defaults assumed.</p>
          ) : (
            <ul className="glassbox-fact-list">
              {trace.assumed.map((assumption) => (
                <li key={assumption.id} className="glassbox-fact-row">
                  <span className="glassbox-fact-text">
                    {assumption.statement}
                    {assumption.reason ? ` — ${assumption.reason}` : ""}
                  </span>
                  {assumption.amountCents !== undefined && (
                    <span className="glassbox-fact-amount">{formatCents(assumption.amountCents)}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="glassbox-drawer-section" aria-label="Steps" data-section="steps">
          <h3>Steps</h3>
          <ol className="glassbox-step-list">
            {trace.steps.map((step, index) => (
              <li key={step.id} className="glassbox-step-row">
                <span className="glassbox-fact-text">
                  {index + 1}. {step.statement} · <span className="glassbox-fact-amount">{formatCents(step.amountCents)}</span>
                </span>
                <span className="glassbox-step-cite">{step.citation}</span>
              </li>
            ))}
          </ol>
        </section>

        {relations.upstream.length > 0 && (
          <section className="glassbox-drawer-section" aria-label="Contributing lines" data-section="contributing">
            <h3>Contributing lines</h3>
            <div className="glassbox-link-stack">
              {relations.upstream.map((linked) => (
                <button
                  key={`${linked.form}-${linked.line}`}
                  type="button"
                  className="glassbox-line-link"
                  onClick={() => onSelectTrace(linked)}
                >
                  {linked.form} · {linked.line} · {linked.label}
                </button>
              ))}
            </div>
          </section>
        )}

        {relations.downstream.length > 0 && (
          <section className="glassbox-drawer-section" aria-label="Affected lines" data-section="affected">
            <h3>Affected lines</h3>
            <div className="glassbox-link-stack">
              {relations.downstream.map((linked) => (
                <button
                  key={`${linked.form}-${linked.line}`}
                  type="button"
                  className="glassbox-line-link"
                  onClick={() => onSelectTrace(linked)}
                >
                  {linked.form} · {linked.line} · {linked.label}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );

  return (
    <>
      <div ref={backdropRef} className="glassbox-drawer-backdrop" aria-hidden="true" onClick={onClose} />
      {isMobileModal ? (
        <div
          ref={(node) => {
            drawerRef.current = node;
          }}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          className="glassbox-drawer"
          aria-labelledby={headingId}
          data-testid="glassbox-inspection-drawer"
          data-inspected-form={trace.form}
          data-inspected-line={trace.line}
        >
          {drawerContent}
        </div>
      ) : (
        <aside
          ref={(node) => {
            drawerRef.current = node;
          }}
          tabIndex={-1}
          className="glassbox-drawer"
          aria-labelledby={headingId}
          data-testid="glassbox-inspection-drawer"
          data-inspected-form={trace.form}
          data-inspected-line={trace.line}
        >
          {drawerContent}
        </aside>
      )}
    </>
  );
}

export function GlassboxWorkspaceShell({
  glassbox,
  children,
}: {
  glassbox: {
    activeTrace: LineProvenance | null;
    allTraces: readonly LineProvenance[];
    activeFallbackEditor?: string | undefined;
    closeInspection: () => void;
    navigateToTrace: (trace: LineProvenance) => void;
    editFromInspection: (anchor: string) => void;
  };
  children: ReactNode;
}) {
  return (
    <div className={`workspace-glassbox-shell${glassbox.activeTrace ? " is-drawer-open" : ""}`}>
      <div className="workspace-glassbox-main">{children}</div>
      {glassbox.activeTrace && (
        <GlassboxInspectionDrawer
          trace={glassbox.activeTrace}
          allTraces={glassbox.allTraces}
          fallbackEditor={glassbox.activeFallbackEditor}
          onClose={glassbox.closeInspection}
          onSelectTrace={glassbox.navigateToTrace}
          onEdit={glassbox.editFromInspection}
        />
      )}
    </div>
  );
}
