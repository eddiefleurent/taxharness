"""Ordered behavioral anchors for the state Cluster C proofs."""

STATE_GRADUATED_C_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/tier-zero.ts": [
        "ncChildDeductionCents: 0,",
        "ncTaxCents: 0,",
        "refundOrOwedCents: 0,",
        "const line = math ? math.line : (cents: number): number => cents;",
        "const warnings = collectStateWarnings(input);",
        'input.state === "none" ? 0 : line(input.stateEstimatedPaymentsCents?.[input.state] ?? (input.state === "NC" ? (input.ncEstimatedPaymentsCents ?? 0) : 0))',
        "if (estimatedPaymentsCents > 0)",
        'code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",',
        "status: stateSupport(input.state),",
        "estimatedPaymentsCents: 0,",
        "const hasComputedReturn = formName !== null;",
        "if (!hasComputedReturn && estimatedPaymentsCents > 0)",
        "const appliedEstimatedCents = hasComputedReturn ? estimatedPaymentsCents : 0;",
        "const balanceCents = sumSafeCents([appliedEstimatedCents, -computedTaxCents]);",
        'status: computedTaxCents > 0 ? "calculated" : stateSupport(code),',
        "totalTaxCents: line(computedTaxCents),",
        "refundCents: Math.max(0, balanceCents),",
        "amountOwedCents: Math.max(0, -balanceCents),",
    ],
}
