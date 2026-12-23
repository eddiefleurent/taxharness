import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AmendPanel } from "../../src/ui/amend/AmendPanel.js";
import "../../src/ui/styles/base.css";
import "../../src/ui/styles/recovery.css";
import "../../src/ui/workbench/workspace.css";
import { corrected } from "./rollover-fixture.js";

const input = TaxReturnInputSchema.parse(corrected);
const result = calculateReturn(input);
const root = document.getElementById("root");
if (!root) throw new Error("Missing preview root");
createRoot(root).render(createElement(AmendPanel, { input, result }));
