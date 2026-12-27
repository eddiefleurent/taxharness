export const CAROLINA_WARNING_READINESS_POLICY = {
  NC_BONUS_DEPRECIATION_ADDBACK_REVIEW: {
    disposition: "confirmable",
    reason: "North Carolina adds back 85% of federal bonus depreciation, and the entered Schedule S additions are lower than that.",
    manualStep: "Enter 85% of the bonus depreciation on Form D-400 Schedule S line 3 in ncScheduleSAdditionsCents.",
    confirmLabel: "Confirm my North Carolina additions are right",
  },
  NC_BONUS_DEPRECIATION_DEDUCTION_REMINDER: { disposition: "advisory" },
  NC_MFS_MORTGAGE_PROPERTY_CAP_REVIEW: { disposition: "advisory" },
  SC_BONUS_DEPRECIATION_ADDBACK_REVIEW: {
    disposition: "confirmable",
    reason: "South Carolina does not allow federal bonus depreciation, and no South Carolina addition is entered for it.",
    manualStep: "Refigure depreciation without the bonus and enter the difference in scOtherAdditionsCents.",
    confirmLabel: "Confirm no South Carolina depreciation addition applies",
  },
  SC_OUT_OF_STATE_PROPERTY_REVIEW: {
    disposition: "confirmable",
    reason: "South Carolina does not tax a resident on rental or real property income from outside the state, or allow the loss.",
    manualStep:
      "Enter net income from out-of-state property in scOtherSubtractionsCents (SC1040 line h), or a net loss in scOtherAdditionsCents (line b).",
    confirmLabel: "Confirm all rental and property income is from South Carolina",
  },
  SC_PART_YEAR_SUBTRACTION_SOURCING_REVIEW: { disposition: "advisory" },
  STATE_GOVERNMENT_RETIREMENT_REVIEW: { disposition: "advisory" },
} as const;
