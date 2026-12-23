import { Fragment } from "react";
import type { FilingPlanField, FilingPlanSection } from "../../export/filing-plan/filing-plan.js";
import { formatUsd } from "../../tax/core/money.js";
import { CheckIcon, CopyIcon } from "../components/icons.js";
import { DataTable } from "../components/primitives.js";

interface WizardVisibleItem {
  item: FilingPlanField;
  key: string;
  display: string;
  copyValue: string | null;
}

interface WizardVisibleSection {
  section: FilingPlanSection;
  items: readonly WizardVisibleItem[];
}

export function wizardLineKey(sectionId: string, label: string, occurrence: number): string {
  return `wizard:${sectionId}-${label}-${occurrence}`;
}

function wizardItemDisplay(item: FilingPlanField): string {
  return item.amountUsd ?? item.value ?? (item.amountCents !== undefined ? formatUsd(item.amountCents) : "");
}

function wizardItemCopyValue(item: FilingPlanField): string | null {
  if (item.amountCents !== undefined) return formatUsd(item.amountCents).replace(/[$,]/g, "");
  if (item.amountUsd) return item.amountUsd.replace(/[$,]/g, "");
  if (item.value) return item.value;
  return null;
}

export function toWizardVisibleSections(
  sections: readonly FilingPlanSection[],
  hideZero: boolean,
  sectionFilter: string,
): WizardVisibleSection[] {
  const result: WizardVisibleSection[] = [];
  for (const section of sections) {
    if (sectionFilter !== "All" && section.id !== sectionFilter) continue;
    const items: WizardVisibleItem[] = [];
    const seen = new Map<string, number>();
    for (const item of section.items) {
      const occurrence = seen.get(item.label) ?? 0;
      seen.set(item.label, occurrence + 1);
      if (hideZero && item.amountCents === 0) continue;
      items.push({
        item,
        key: wizardLineKey(section.id, item.label, occurrence),
        display: wizardItemDisplay(item),
        copyValue: wizardItemCopyValue(item),
      });
    }
    if (hideZero && items.length === 0) continue;
    result.push({ section, items });
  }
  return result;
}

function wizardNoteKey(sectionId: string, index: number): string {
  return `${sectionId}-note-${index}`;
}

export function WizardSectionsTable({
  sections,
  checkedSet,
  copied,
  onToggle,
  onCopy,
}: {
  sections: readonly WizardVisibleSection[];
  checkedSet: ReadonlySet<string>;
  copied: string | null;
  onToggle: (key: string) => void;
  onCopy: (key: string, label: string, plainText: string, displayText: string) => void;
}) {
  return (
    <DataTable
      caption="Transfer sheet by wizard screen"
      wrapRegionLabel="Transfer sheet"
      tableClassName="sheet-table"
      colGroupSpan={4}
      columns={[
        { key: "entered", label: "Entered", className: "col-entered" },
        { key: "step", label: "Step", className: "col-line" },
        { key: "description", label: "Description" },
        { key: "amount", label: "Amount", className: "num" },
      ]}
    >
      {sections.length === 0 ? (
        <tr>
          <td colSpan={4} className="table-empty">
            No wizard screen data yet.
          </td>
        </tr>
      ) : (
        sections.map(({ section, items }) => (
          <Fragment key={section.id}>
            <tr className="group-row">
              <th scope="colgroup" colSpan={4}>
                {section.wizardOrder}. {section.title}
              </th>
            </tr>
            {section.notes.map((note, index) => (
              <tr key={wizardNoteKey(section.id, index)}>
                <td />
                <td />
                <td colSpan={2} className="efile-note">
                  {note}
                </td>
              </tr>
            ))}
            {items.length === 0 ? (
              <tr key={`${section.id}-empty-0`}>
                <td />
                <td />
                <td colSpan={2} className="table-empty">
                  No entries
                </td>
              </tr>
            ) : (
              items.map(({ item, key, display, copyValue }) => {
                const entered = copyValue !== null && checkedSet.has(key);
                const rowClass = [item.amountCents === 0 ? "is-zero" : "", entered ? "is-entered" : ""].filter(Boolean).join(" ");
                return (
                  <tr key={key} className={rowClass || undefined}>
                    <td className="col-entered">
                      {copyValue !== null && (
                        <label className="sheet-entered-target">
                          <input
                            type="checkbox"
                            checked={entered}
                            aria-label={`Mark ${item.label} as entered`}
                            onChange={() => onToggle(key)}
                          />
                        </label>
                      )}
                    </td>
                    <th scope="row" className="td-mono col-line">
                      {section.wizardOrder}
                    </th>
                    <td>{item.label}</td>
                    <td className="num">
                      {copyValue !== null ? (
                        <button
                          type="button"
                          className={`copy-amount${copied === key ? " is-copied" : ""}`}
                          aria-label={`Copy ${item.label} ${display}`}
                          onClick={() => onCopy(key, item.label, copyValue, display)}
                        >
                          {display}
                          <span className="copy-icon" aria-hidden="true">
                            {copied === key ? <CheckIcon size={13} /> : <CopyIcon />}
                          </span>
                        </button>
                      ) : (
                        display
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </Fragment>
        ))
      )}
    </DataTable>
  );
}
