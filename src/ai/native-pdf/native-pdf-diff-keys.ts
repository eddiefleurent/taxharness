export const METADATA_SCALAR_KEYS = [
  "copyLabel",
  "ein",
  "sharesTransferred",
  "quantity",
  "box2DateWon",
  "box5Transaction",
  "marketplaceIdentifier",
  "policyNumber",
  "coverageStartDate",
  "coverageEndDate",
  "box1DateOfIdentifiableEvent",
  "box4DebtDescription",
  "dateCertified",
] as const;

export const IGNORED_SCALAR_KEYS = ["label", "description"] as const;

export const PARTY_NAME_KEYS = ["employeeName", "payerOrEmployerName", "recipientName"] as const;
