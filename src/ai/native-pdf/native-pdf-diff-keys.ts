export const METADATA_SCALAR_KEYS = [
  "copyLabel",
  "ein",
  "box5Transaction",
  "marketplaceIdentifier",
  "policyNumber",
  "box4DebtDescription",
] as const;

export const IGNORED_SCALAR_KEYS = ["label", "description"] as const;

export const PARTY_NAME_KEYS = ["employeeName", "payerOrEmployerName", "recipientName"] as const;
