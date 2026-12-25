import { PDFDocument } from "pdf-lib";
import { parseTxf } from "../../src/parsers/txf.js";
import type { IngestDocument } from "../../src/pipeline/ingest.js";
import { FORM_1098_PMI_CENTS, FORM_1098_PRINCIPAL_CENTS, wageParts } from "./conservation-oracle.js";
import { isExtendedKind } from "./conservation-oracle-extended.js";
import { buildExtendedFamilies, extendedNativeTranscription } from "./conservation-scenarios-extended.js";
import {
  ADDRESS_A,
  ADDRESS_B,
  ALT_CENTS,
  BASE_CENTS,
  PARTY_A,
  PARTY_B,
  SOURCE_A,
  SOURCE_B,
  TAX_YEAR,
  importIdentity,
  type Channel,
  type EngineRecord,
  type Family,
  type Kind,
  type Observation,
  type ObservationLifecycle,
  type Pack,
} from "./conservation-types.js";

function money(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function nativeTranscription(o: Observation): Record<string, unknown> {
  const identity = {
    payerOrEmployerName: o.party,
    ...(o.account ? { accountLast4: o.account.slice(-4) } : {}),
    ...(o.owner ? { ownerHint: o.owner } : {}),
    ...(o.lifecycle === "corrected" ? { corrected: true } : {}),
    ...(o.lifecycle === "void" ? { voided: true } : {}),
  };
  const envelope = {
    pageKind: o.continuation ? "continuation" : "tax_form",
    taxYear: TAX_YEAR,
    legibility: "clear",
  };
  if (isExtendedKind(o.kind)) return extendedNativeTranscription({ ...o, kind: o.kind }, envelope, identity);
  switch (o.kind) {
    case "w2": {
      const w = wageParts(o.amountCents);
      return {
        ...envelope,
        w2s: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            employeeName: "Conservation Primary",
            box1Wages: money(w.box1WagesCents),
            box2FedWithheld: money(w.box2FedWithheldCents),
            box3SsWages: money(w.box3SsWagesCents),
            box4SsWithheld: money(w.box4SsWithheldCents),
            box5MedicareWages: money(w.box5MedicareWagesCents),
            box6MedicareWithheld: money(w.box6MedicareWithheldCents),
            states: [{ box15State: "NC", box16StateWages: money(w.box16StateWagesCents), box17StateWithheld: money(w.box17StateWithheldCents) }],
          },
        ],
      };
    }
    case "1099_int":
      return {
        ...envelope,
        form1099Ints: [
          {
            ...identity,
            box1Interest: money(o.amountCents),
            box3UsTreasuryInterest: "0.00",
            box4FedWithheld: "0.00",
            box8TaxExemptInterest: "0.00",
          },
        ],
      };
    case "1099_div":
      return {
        ...envelope,
        form1099Divs: [
          {
            ...identity,
            box1aOrdinaryDividends: money(o.amountCents),
            box1bQualifiedDividends: "0.00",
            box2aCapitalGainDistributions: "0.00",
            box4FedWithheld: "0.00",
            box5Section199aDividends: "0.00",
            box7ForeignTaxPaid: "0.00",
            box12ExemptInterestDividends: "0.00",
            usTreasuryDividend: "0.00",
          },
        ],
      };
    case "crypto":
    case "1099_b":
      return {
        ...envelope,
        capitalLots: [
          {
            ...identity,
            source: o.kind === "crypto" ? "crypto" : "1099-b",
            form8949Box: o.kind === "crypto" ? "H" : "A",
            description: `ASSET ${o.party}`,
            term: "short",
            covered: o.kind !== "crypto",
            dateAcquired: "2025-01-15",
            dateSold: "2025-06-15",
            proceeds: money(o.amountCents),
            basis: money(1_000_000),
            washSale: "0.00",
            gainLoss: money(o.amountCents - 1_000_000),
          },
        ],
      };
    case "form_3921":
      return {
        ...envelope,
        form3921s: [
          {
            ...identity,
            dateGranted: "2022-01-15",
            dateExercised: "2025-03-10",
            exercisePricePerShare: "10.00",
            fmvPerShareAtExercise: "50.00",
            sharesTransferred: String(o.amountCents),
          },
        ],
      };
    case "form_3922":
      return {
        ...envelope,
        form3922s: [
          {
            ...identity,
            dateGranted: "2024-06-01",
            datePurchased: "2025-06-01",
            fmvAtGrant: "55.00",
            fmvAtPurchase: "60.00",
            purchasePricePerShare: "51.00",
            sharesTransferred: String(o.amountCents),
            dateTitleTransferred: "2025-06-02",
          },
        ],
      };
    case "form_1098":
      return {
        ...envelope,
        form1098s: [
          {
            ...identity,
            box1MortgageInterest: money(o.amountCents),
            box2OutstandingPrincipal: money(FORM_1098_PRINCIPAL_CENTS),
            box5MortgageInsurancePremiums: money(FORM_1098_PMI_CENTS),
            box6PointsPaid: "300.50",
            propertyTax: "2500.49",
          },
        ],
      };
    case "1099_r":
      return {
        ...envelope,
        form1099Rs: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            box1GrossDistribution: money(o.amountCents),
            box2aTaxableAmount: money(o.amountCents),
            box2bTaxableNotDetermined: false,
            box4FedWithheld: money(Math.trunc(o.amountCents / 10)),
            box7DistributionCode: "7",
            box7IraSepSimple: false,
            states: [{ state: "NC", stateTaxWithheld: "0.00" }],
          },
        ],
      };
    case "1099_nec":
      return {
        ...envelope,
        form1099Necs: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            box1NonemployeeComp: money(o.amountCents),
            box4FedWithheld: "0.00",
            states: [{ state: "NC", stateTaxWithheld: "0.00" }],
          },
        ],
      };
    case "1099_misc":
      return {
        ...envelope,
        form1099Miscs: [
          {
            ...identity,
            ownerHint: o.owner ?? "primary",
            box1Rents: "0.00",
            box2Royalties: "0.00",
            box3OtherIncome: money(o.amountCents),
            box4FedWithheld: "0.00",
            box8SubstitutePayments: "0.00",
            states: [{ state: "NC", stateTaxWithheld: "0.00" }],
          },
        ],
      };
  }
}

export function txfDocument(o: Observation): string {
  const whole = Math.trunc(o.amountCents / 100);
  const frac = String(o.amountCents % 100).padStart(2, "0");
  const account = o.account ?? "1";
  if (o.kind === "1099_b") {
    return `V042\nA${o.party}\nD12/31/2025\n^\nTD\nN321\nC${account}\nL${account}\nPASSET ${o.party}\nD01/15/2025\nD06/15/2025\n$10000.00\n$${whole}.${frac}\n^\n`;
  }
  const code = o.kind === "1099_int" ? 287 : 286;
  return `V042\nA${o.party}\nD12/31/2025\n^\nTD\nN${code}\nC${account}\nL${account}\nP${o.party}\n$${whole}.${frac}\n^\n`;
}

export function parsedTxfRecord(o: Observation): EngineRecord {
  if (o.kind !== "1099_int" && o.kind !== "1099_div" && o.kind !== "1099_b") {
    throw new Error(`${o.kind} has no structured TXF import`);
  }
  const parsed = parseTxf(txfDocument(o));
  if (o.kind === "1099_b") {
    const lot = parsed.capitalLots[0];
    if (!lot || parsed.form1099Ints.length || parsed.form1099Divs.length || parsed.warnings.length) {
      throw new Error(`TXF shape for ${o.kind}`);
    }
    return lot;
  }
  const form = o.kind === "1099_int" ? parsed.form1099Ints[0] : parsed.form1099Divs[0];
  const other = o.kind === "1099_int" ? parsed.form1099Divs.length : parsed.form1099Ints.length;
  if (!form || other || parsed.capitalLots.length || parsed.warnings.length) {
    throw new Error(`TXF shape for ${o.kind}`);
  }
  return form;
}

export const PAGE_WIDTH_BASE = 400;

export function pageMarkerIndex(order: Observation[], observation: Observation): number {
  const identities = [...new Set(order.map(importIdentity))];
  return identities.indexOf(importIdentity(observation)) + 1;
}

const pdfCache = new Map<string, Uint8Array>();

async function syntheticPdfBytes(markerIndices: readonly number[]): Promise<Uint8Array> {
  const key = markerIndices.join(",");
  const cached = pdfCache.get(key);
  if (cached) return new Uint8Array(cached);
  const pdf = await PDFDocument.create({ updateMetadata: false });
  for (const markerIndex of markerIndices) {
    pdf.addPage([PAGE_WIDTH_BASE + markerIndex, 600]);
  }
  const saved = await pdf.save({ useObjectStreams: false });
  pdfCache.set(key, saved);
  return new Uint8Array(saved);
}

export async function documentsFor(order: Observation[], pack: Pack): Promise<{ docs: IngestDocument[] }> {
  if (pack === "pages") {
    const content = await syntheticPdfBytes(order.map((o) => pageMarkerIndex(order, o)));
    return {
      docs: [{ filename: "bundle.pdf", mimeType: "application/pdf", content }],
    };
  }
  if (pack === "statements") {
    const statements = [...new Set(order.map((o) => o.statement))];
    const docs = await Promise.all(
      statements.map(async (statement, index): Promise<IngestDocument> => {
        const filename = `statement-${index}.pdf`;
        const pages = order.filter((o) => o.statement === statement);
        const content = await syntheticPdfBytes(pages.map((o) => pageMarkerIndex(order, o)));
        return { filename, mimeType: "application/pdf", content };
      }),
    );
    return { docs };
  }
  const docs = await Promise.all(
    order.map(async (observation, index): Promise<IngestDocument> => {
      if (observation.channel === "structured") {
        return { filename: `doc-${index}.txf`, mimeType: "application/x-txf" as const, content: txfDocument(observation) };
      }
      const filename = `doc-${index}.pdf`;
      const content = await syntheticPdfBytes([pageMarkerIndex(order, observation)]);
      return { filename, mimeType: "application/pdf" as const, content };
    }),
  );
  return { docs };
}

export function permutations<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  const out: T[][] = [];
  const seen = new Set<T>();
  for (let i = 0; i < items.length; i++) {
    const head = items[i];
    if (head === undefined) continue;
    if (seen.has(head)) continue;
    seen.add(head);
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) out.push([head, ...tail]);
  }
  return out;
}

export function observationOrders(family: Family): Observation[][] {
  if (family.pack !== "statements") return permutations(family.observations);
  const statements = [...new Set(family.observations.map((o) => o.statement))];
  return permutations(statements).map((order) =>
    order.flatMap((statement) => family.observations.filter((o) => o.statement === statement)),
  );
}

let serial = 0;

function observation(
  kind: Kind,
  sourceId: string,
  channel: Channel,
  party: string,
  amountCents: number,
  account?: string,
  lifecycle?: ObservationLifecycle,
  owner?: "primary" | "spouse",
): Observation {
  serial += 1;
  return {
    obsId: `o${serial}`,
    sourceId,
    kind,
    channel,
    party,
    amountCents,
    ...(account ? { account } : {}),
    ...(owner ? { owner } : {}),
    ...(lifecycle && lifecycle !== "normal" ? { lifecycle } : {}),
  };
}

function pair(kind: Kind, pattern: "duplicate" | "distinct" | "conflict", channels: Channel[]): Observation[] {
  const [first, second] = channels;
  if (!first || !second) throw new Error("pair needs two channels");
  if (pattern === "duplicate") {
    return [
      observation(kind, SOURCE_A, first, PARTY_A, BASE_CENTS),
      observation(kind, SOURCE_A, second, PARTY_A, BASE_CENTS),
    ];
  }
  if (pattern === "distinct") {
    return [
      observation(kind, SOURCE_A, first, PARTY_A, BASE_CENTS),
      observation(kind, SOURCE_B, second, PARTY_B, BASE_CENTS),
    ];
  }
  return [
    observation(kind, SOURCE_A, first, PARTY_A, BASE_CENTS),
    observation(kind, SOURCE_A, second, PARTY_A, ALT_CENTS),
  ];
}

const TXF_CAPABLE_KINDS: ReadonlySet<Kind> = new Set(["1099_int", "1099_div", "1099_b"]);

export function pdfReuploadFamily(kind: Kind, amount: number): Family {
  const original = observation(kind, SOURCE_A, "pdf", PARTY_A, amount);
  return {
    id: `duplicate-and-distinct-${kind}`,
    kind,
    pack: "documents",
    expect: "conserved",
    observations: [original, original, observation(kind, SOURCE_B, "pdf", PARTY_B, amount)],
  };
}

export function buildFamilies(): Family[] {
  const families: Family[] = [];
  const kinds: Kind[] = ["1099_int", "1099_div", "w2", "1099_b", "1099_r", "1099_nec", "1099_misc"];
  for (const kind of kinds) {
    const pairs: Channel[][] = TXF_CAPABLE_KINDS.has(kind)
      ? [["pdf", "pdf"], ["structured", "structured"], ["pdf", "structured"]]
      : [["pdf", "pdf"]];
    for (const channels of pairs) {
      for (const pattern of ["duplicate", "distinct", "conflict"] as const) {
        families.push({
          id: `${pattern}-${kind}-${channels.join("-")}-documents`,
          kind,
          pack: "documents",
          expect: "conserved",
          observations: pair(kind, pattern, channels),
        });
      }
    }
    const copies = [0, 1, 2].map(() => observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS));
    families.push({
      id: `triplicate-${kind}-pdf-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "conserved",
      observations: copies,
    });
    families.push({
      id: `pair-plus-${kind}-pdf-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "conserved",
      observations: [
        observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS),
        observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS),
        observation(kind, SOURCE_B, "pdf", PARTY_B, BASE_CENTS),
      ],
    });
    families.push({
      id: `token-suffix-${kind}-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "conserved",
      observations: [
        observation(kind, SOURCE_A, "pdf", ADDRESS_A, BASE_CENTS),
        observation(kind, SOURCE_B, "pdf", ADDRESS_B, BASE_CENTS),
      ],
    });
    if (kind === "1099_int" || kind === "1099_div") {
      families.push({
        id: `distinct-account-${kind}-pdf-pdf-documents`,
        kind,
        pack: "documents",
        expect: "conserved",
        observations: [
          observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS, "1"),
          observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS, "2"),
        ],
      });
    }
    if (TXF_CAPABLE_KINDS.has(kind)) {
      families.push({
        id: `pdf-txf-overlap-${kind}-pdf-pdf-structured-documents`,
        kind,
        pack: "documents",
        expect: "conserved",
        observations: [
          observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS),
          observation(kind, SOURCE_B, "pdf", PARTY_B, BASE_CENTS),
          observation(kind, SOURCE_A, "structured", PARTY_A, BASE_CENTS),
        ],
      });
    }
    if (kind !== "1099_b") {
      families.push({
        id: `duplicate-${kind}-pdf-pdf-pages`,
        kind,
        pack: "pages",
        expect: "conserved",
        observations: pair(kind, "duplicate", ["pdf", "pdf"]),
      });
    }
    families.push({
      id: `void-plus-normal-${kind}-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "lifecycle",
      observations: [
        observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS, undefined, "void"),
        observation(kind, SOURCE_B, "pdf", PARTY_B, ALT_CENTS),
      ],
    });
    families.push({
      id: `corrected-supersedes-${kind}-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "lifecycle",
      observations: [
        observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS),
        observation(kind, SOURCE_A, "pdf", PARTY_A, ALT_CENTS, undefined, "corrected"),
      ],
    });
    families.push({
      id: `corrected-plus-distinct-${kind}-pdf-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "lifecycle",
      observations: [
        observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS),
        observation(kind, SOURCE_A, "pdf", PARTY_A, ALT_CENTS, undefined, "corrected"),
        observation(kind, SOURCE_B, "pdf", PARTY_B, BASE_CENTS),
      ],
    });
  }
  for (const kind of ["crypto", "form_3921", "form_3922", "form_1098"] as const) {
    const amount = kind === "form_3921" ? 200 : kind === "form_3922" ? 50 : 1_400_050;
    const altAmount = kind === "form_3921" ? 250 : kind === "form_3922" ? 75 : 1_600_050;
    families.push(pdfReuploadFamily(kind, amount));
    families.push({
      id: `conflict-${kind}-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "conserved",
      observations: [
        observation(kind, SOURCE_A, "pdf", PARTY_A, amount),
        observation(kind, SOURCE_A, "pdf", PARTY_A, altAmount),
      ],
    });
    families.push({
      id: `token-suffix-${kind}-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "conserved",
      observations: [
        observation(kind, SOURCE_A, "pdf", ADDRESS_A, amount),
        observation(kind, SOURCE_B, "pdf", ADDRESS_B, amount),
      ],
    });
    families.push({
      id: `void-plus-normal-${kind}-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "lifecycle",
      observations: [
        observation(kind, SOURCE_A, "pdf", PARTY_A, amount, undefined, "void"),
        observation(kind, SOURCE_B, "pdf", PARTY_B, altAmount),
      ],
    });
    families.push({
      id: `corrected-supersedes-${kind}-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "lifecycle",
      observations: [
        observation(kind, SOURCE_A, "pdf", PARTY_A, amount),
        observation(kind, SOURCE_A, "pdf", PARTY_A, altAmount, undefined, "corrected"),
      ],
    });
  }
  for (const kind of ["1099_r", "1099_misc"] as const) {
    families.push({
      id: `mfj-spouse-owner-corrected-${kind}-pdf-pdf-pdf-documents`,
      kind,
      pack: "documents",
      expect: "lifecycle",
      observations: [
        observation(kind, SOURCE_A, "pdf", PARTY_A, BASE_CENTS, undefined, "normal", "primary"),
        observation(kind, SOURCE_A, "pdf", PARTY_A, ALT_CENTS, undefined, "corrected", "primary"),
        observation(kind, SOURCE_B, "pdf", PARTY_A, BASE_CENTS, undefined, "normal", "spouse"),
      ],
    });
  }

  const lotPage = (statement: string, source: string, account: string, amount: number, lifecycle?: ObservationLifecycle, continuation = false): Observation => ({
    ...observation("1099_b", source, "pdf", PARTY_A, amount, account, lifecycle),
    statement, continuation,
  });
  families.push({
    id: "multi-page-1099-b-statement-lifecycle",
    kind: "1099_b",
    pack: "statements",
    expect: "lifecycle",
    observations: [
      lotPage("original", SOURCE_A, "831490", BASE_CENTS),
      lotPage("original", SOURCE_A, "831490", BASE_CENTS + 50, undefined, true),
      lotPage("correction", SOURCE_A, "831490", ALT_CENTS, "corrected"),
      lotPage("correction", SOURCE_A, "831490", ALT_CENTS + 50, "corrected", true),
      lotPage("unrelated", SOURCE_B, "831491", BASE_CENTS + 100),
      lotPage("unrelated", SOURCE_B, "831491", ALT_CENTS + 100, "void", true),
    ],
  });
  families.push(...buildExtendedFamilies(observation));
  return families;
}
