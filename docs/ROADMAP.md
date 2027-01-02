# TaxHarness Roadmap

Open priorities and scope boundaries. Detailed technical caveats live in [VERIFICATION_GAPS.md](VERIFICATION_GAPS.md).

## Up Next
- [ ] **2026 official IRS & state AcroForm export (blocked on upstream):** Flip `SUPPORTED_ACROFORM_YEARS` in `src/export/acroform-years.ts` (currently `[2025]`) to include 2026 once final 2026 IRS and state AcroForm PDFs publish and pass fill-and-readback verification (105 SHA-256 templates pinned in `scripts/dev/forms-2026.sha256`, #1148: 56 federal, 49 state across 22 jurisdictions).
- [ ] **2026 state parity tail:** Replace the 2 remaining provisional/carried-over 2026 state parameters across two states (`DC`, `ID`; 12 confirmed) as final state tables publish, and expand local/PTE edge cases tracked in [VERIFICATION_GAPS.md](VERIFICATION_GAPS.md).
- [ ] **External-oracle expansion:** Expand PolicyEngine-US `scripts/oracles/oracle-multi-state.ts` 2025 multi-state profiles to wider local-tax, credit, and income coverage; run live NBER TAXSIM-35 2025–2026 sweeps once NBER beta supports `>= 2025`.
- [ ] **Mobile browser polish:** End-to-end usability and accessibility testing on physical iOS Safari and Android Chrome.
- [x] **Scenario & tax-cliff planner:** Shipped deterministic cliff-aware scenario planner (`taxharness_scenario_plan`, #1129) in MCP.

## Out of Scope
- Direct IRS MeF XML e-file transmission.
- Direct payroll or brokerage OAuth auto-import (FDX, Plaid).
- Entity-level returns (Forms 1065, 1120-S, 1041), Form 1040-NR, Form 709, and PFIC (Form 8621).
