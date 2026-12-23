import { EditIcon } from "../components/icons.js";
import { Button } from "../components/ui-primitives.js";

interface ManualEntryCardProps {
  onStartBlank: () => void;
}

export function ManualEntryCard({ onStartBlank }: ManualEntryCardProps) {
  return (
    <section className="card manual-entry-card" aria-labelledby="manual-entry-card-title" data-testid="manual-entry-card">
      <div className="manual-entry-card-copy">
        <h2 id="manual-entry-card-title">Start from a blank return</h2>
        <p>
          Quick-edit W-2 figures or paste a full TaxReturnInput JSON in the review inspector, or drive the return from your local MCP
          client.
        </p>
      </div>
      <div className="manual-entry-card-actions">
        <Button variant="primary" className="manual-entry-start-btn" data-testid="manual-entry-start-blank" onClick={onStartBlank}>
          <EditIcon />
          Start blank return
        </Button>
      </div>
    </section>
  );
}
