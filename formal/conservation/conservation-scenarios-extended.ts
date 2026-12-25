import { type ExtendedKind, monthFor1095A } from "./conservation-oracle-extended.js";
import { CONSERVATION_REGISTRY } from "./conservation-registry.js";
import {
  ADDRESS_A,
  ADDRESS_B,
  PARTY_A,
  PARTY_B,
  SOURCE_A,
  SOURCE_B,
  TAX_YEAR,
  type Family,
  type Observation,
  type ObservationLifecycle,
} from "./conservation-types.js";

function money(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function extendedNativeTranscription(
  o: Observation & { kind: ExtendedKind },
  envelope: Record<string, unknown>,
  identity: Record<string, unknown>,
): Record<string, unknown> {
  switch (o.kind) {
    case "1099_g":
      return {
        ...envelope,
        form1099Gs: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            box1Unemployment: money(o.amountCents),
            box4FedWithheld: money(Math.trunc(o.amountCents / 10)),
            states: [{ state: "NC", stateTaxWithheld: "0.00" }],
          },
        ],
      };
    case "1099_k":
      return {
        ...envelope,
        form1099Ks: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            box1aGrossAmount: money(o.amountCents),
            box4FedWithheld: "0.00",
            box8StateWithheld: "0.00",
            state: "NC",
            isPersonalOrNonBusiness: false,
          },
        ],
      };
    case "w2_g":
      return {
        ...envelope,
        formW2Gs: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            box1GrossWinnings: money(o.amountCents),
            box2DateWon: "2025-05-10",
            box4FedWithheld: money(Math.trunc(o.amountCents / 10)),
            box15StateWithheld: "0.00",
            state: "NC",
          },
        ],
      };
    case "form_1098e":
      return {
        ...envelope,
        form1098Es: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            box1StudentLoanInterest: money(o.amountCents),
          },
        ],
      };
    case "1099_q": {
      const earnings = Math.trunc(o.amountCents / 4);
      return {
        ...envelope,
        form1099Qs: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            box1GrossDistribution: money(o.amountCents),
            box2Earnings: money(earnings),
            box3Basis: money(o.amountCents - earnings),
            box5AccountType: "529",
          },
        ],
      };
    }
    case "1099_sa":
      return {
        ...envelope,
        form1099SAs: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            box1GrossDistribution: money(o.amountCents),
            box2EarningsOnExcess: "0.00",
            box3DistributionCode: "1",
            box5AccountType: "hsa",
          },
        ],
      };
    case "ssa_1099": {
      const owner = o.owner ?? (o.party === PARTY_B || o.party === ADDRESS_B ? "spouse" : "primary");
      return {
        ...envelope,
        ssa1099s: [
          {
            ...identity,
            ownerHint: owner,
            recipientName: o.party,
            box5NetBenefits: money(o.amountCents),
            box6VoluntaryTaxWithheld: money(Math.trunc(o.amountCents / 10)),
          },
        ],
      };
    }
    case "schedule_k1":
      return {
        ...envelope,
        scheduleK1s: [
          {
            ...identity,
            ein: o.party === PARTY_B || o.party === ADDRESS_B ? "98-7654321" : "12-3456789",
            ownerHint: o.owner ?? "primary",
            k1Form: "1065",
            k1OrdinaryBusiness: money(o.amountCents),
          },
        ],
      };
    case "form_1098t":
      return {
        ...envelope,
        form1098Ts: [
          {
            ...identity,
            recipientName: o.party,
            box1PaymentsReceived: money(o.amountCents),
            box5ScholarshipsGrants: "0.00",
            box8AtLeastHalfTime: true,
            box9GraduateStudent: false,
          },
        ],
      };
    case "form_1095a": {
      const month = monthFor1095A(o);
      return {
        ...envelope,
        form1095As: [
          {
            ...identity,
            marketplaceIdentifier: "FFM",
            policyNumber: month === 2 ? "POL-2002" : "POL-1001",
            recipientName: o.party,
            months: [
              {
                month,
                enrollmentPremium: money(o.amountCents),
                slcsp: money(o.amountCents + 10_000),
                aptc: money(Math.trunc(o.amountCents / 2)),
              },
            ],
          },
        ],
      };
    }
    case "1099_ltc":
      return {
        ...envelope,
        form1099Ltcs: [
          {
            ...identity,
            recipientName: o.party,
            box1GrossLtcBenefits: money(o.amountCents),
            box2AcceleratedDeathBenefits: "0.00",
            box3PerDiem: false,
            box3ReimbursedAmount: true,
            box4QualifiedContract: true,
            box5ChronicallyIll: true,
            box5TerminallyIll: false,
          },
        ],
      };
    case "1099_c":
      return {
        ...envelope,
        form1099Cs: [
          {
            ...identity,
            recipientName: o.party,
            box1DateOfIdentifiableEvent: `${TAX_YEAR}-04-15`,
            box2AmountOfDebtDischarged: money(o.amountCents),
            box3InterestIncluded: "0.00",
            box4DebtDescription: "Credit Card",
            box5PersonallyLiable: true,
          },
        ],
      };
  }
}

export const EXTENDED_KINDS: readonly ExtendedKind[] = [
  "1099_g",
  "1099_k",
  "w2_g",
  "form_1098e",
  "1099_q",
  "1099_sa",
  "ssa_1099",
  "schedule_k1",
  "form_1098t",
  "form_1095a",
  "1099_ltc",
  "1099_c",
];

type MakeObs = (
  kind: ExtendedKind,
  sourceId: string,
  channel: "pdf",
  party: string,
  amountCents: number,
  account?: string,
  lifecycle?: ObservationLifecycle,
  owner?: "primary" | "spouse",
) => Observation;

export function buildExtendedFamilies(makeObs: MakeObs): Family[] {
  const families: Family[] = [];
  for (const kind of EXTENDED_KINDS) {
    const spec = CONSERVATION_REGISTRY[kind];
    const amount = spec.defaultAmountCents;
    const altAmount = spec.altAmountCents;
    const original = makeObs(kind, SOURCE_A, "pdf", PARTY_A, amount);
    families.push({
      id: `duplicate-and-distinct-${kind}`,
      kind,
      pack: "documents",
      expect: "conserved",
      observations: [original, original, makeObs(kind, SOURCE_B, "pdf", PARTY_B, amount)],
    });
    if (kind !== "form_1095a") {
      families.push({
        id: `token-suffix-${kind}-pdf-pdf-documents`,
        kind,
        pack: "documents",
        expect: "conserved",
        observations: [
          makeObs(kind, SOURCE_A, "pdf", ADDRESS_A, amount),
          makeObs(kind, SOURCE_B, "pdf", ADDRESS_B, amount),
        ],
      });
    }
    families.push({
      id: `void-plus-normal-${kind}-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "lifecycle",
      observations: [
        makeObs(kind, SOURCE_A, "pdf", PARTY_A, amount, undefined, "void"),
        makeObs(kind, SOURCE_B, "pdf", PARTY_B, altAmount),
      ],
    });
    families.push({
      id: `corrected-supersedes-${kind}-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "lifecycle",
      observations: [
        makeObs(kind, SOURCE_A, "pdf", PARTY_A, amount),
        makeObs(kind, SOURCE_A, "pdf", PARTY_A, altAmount, undefined, "corrected"),
      ],
    });
  }
  return families;
}
