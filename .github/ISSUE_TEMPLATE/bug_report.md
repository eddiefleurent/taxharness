---
name: Bug Report
about: Report a reproducible bug without personal tax information.
title: "[Bug]: "
labels: ["bug"]
---

**Privacy warning:** NEVER paste SSNs, EINs, names, street addresses, account numbers, employer/payer/broker names, real API keys, or raw PDFs. Use synthetic values (`Jane Doe`, `000-00-0000`, `example@invalid.test`) or the built-in sample returns.

### What happened

<!-- What you expected vs. what actually happened. -->

### Steps to reproduce

1.
2.
3.

### Environment

- TaxHarness commit or version:
- OS / Bun / Node / browser:
- Mode: workbench (`bun run serve` / `bun run dev:ui`) / local MCP stdio / loopback HTTP MCP
- Document input mode (manual / structured import / local MCP `pdfPages` transcription):

### Verification already run

- [ ] `make check-fast`
- [ ] Relevant targeted `vitest --maxWorkers=2` file(s)

### Zero-PII confirmation

- [ ] This report contains no personal tax data, real credentials, or raw returns/PDFs.
