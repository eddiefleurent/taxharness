# Changelog

All notable changes to TaxHarness will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Initial public **TaxHarness** release under `AGPL-3.0-only`, with `NOTICE`, `THIRD_PARTY_NOTICES.md`, `CODE_OF_CONDUCT.md`, and `CHANGELOG.md`.
- Expanded tax disclaimers across the Review & Export Workbench footer, generated PDFs, transfer sheets, and documentation.
- Dedicated `docs/MCP.md` reference covering compact/full modes, QuickJS sandbox limits, `.staged-batches` disk persistence, and the local UI bridge protocol.
- OS per-user app-data default workspace storage (`0700`/`0600` permissions) and a startup purge of expired `.staged-batches` files.

### Fixed
- Form 8962 Part V uses half of the couple's actual household income and covers the month of the wedding (Reg. 1.36B-4(b)(2)(ii)(B)). `taxpayerPreMarriageMagiCents` and `spousePreMarriageMagiCents` are now optional and ignored, so saved drafts still load, with a notice that the amounts are not used.
- Form 2441 deems student or disabled earned income only on a joint return (IRC 21(d)(2)).
- Form 8615 line 1 adds back Schedule C and Schedule F losses (net of any amount Form 461 restored) and the net operating loss deduction.

### Removed
- Removed OpenRouter PDF/image extraction and its external model client path (#324): `OPENROUTER_API_KEY`, `useByokAi`, model environment overrides, and UI extraction consent. Legacy `byok_pdf` rollover citations are retained on load for backwards compatibility.

## [0.1.0] - 2026-12-19

### Added
- Local-first, integer-cent US tax engine covering Federal Form 1040 (plus common schedules and forms) and all 50 states + DC for tax years 2022–2026 using IRS Revenue Procedure parameters.
- Deterministic structured file imports (CSV, XLS/XLSX, TXF, JSON) and optional BYOK OpenRouter PDF/image extraction with `provider.zdr: true` (removed in Unreleased).
- Official 2025 PDF filing packet generation (`make fetch-forms`), Transfer Sheet export, and TXF v042 export.
- Local MCP server over stdio and loopback Streamable HTTP for validation, calculation, receipts, interview planning, cross-checks, reconciliation, and versioned workspace management.
- Local Review & Export Workbench UI served over loopback with host/origin guards and strict CSP headers.
- Verification suite including golden return fixtures, independent-oracle property tests, Z3 formal worksheet proofs, state/TXF/export verifiers, and mutation fidelity gates.
