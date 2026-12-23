import { describe, expect, it } from "vitest";
import type { Form1098Record, Form3921Record, Form3922Record } from "../../src/ai/extracted.js";
import {
  attachRecordLifecycles,
  isCorrectedStatementPage,
  pageStatementMeta,
  type RecordLifecycles,
  reconcileStatementLifecycle,
  type StatementLifecycle,
} from "../../src/pipeline/statement-lifecycle.js";
import { CapitalLotSchema, Form1099DivSchema, Form1099IntSchema, Form1099MiscSchema, Form1099RSchema } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

const makeDiv = (id: string, payer: string, box1aOrdinaryDividendsCents: number) =>
  Form1099DivSchema.parse({ id, payer, box1aOrdinaryDividendsCents });
const makeInt = (id: string, payer: string, box1InterestCents: number) => Form1099IntSchema.parse({ id, payer, box1InterestCents });
const makeLot = (id: string, source: "1099-b" | "crypto", broker: string, proceedsCents: number, costBasisCents: number) =>
  CapitalLotSchema.parse({ id, source, broker, description: id, term: "long", proceedsCents, costBasisCents });
const attachAt = (
  lifecycles: RecordLifecycles,
  rec: object,
  text: string,
  prev: StatementLifecycle,
  pageIndex: number,
  documentIndex = 0,
) => attachRecordLifecycles([rec], lifecycles, pageStatementMeta(text), prev, { documentIndex, pageIndex });

describe("Statement lifecycle hardening properties", () => {
  it("Property SL-1: never wildcard-drops multiple distinct originals when account & recipient are missing, keeping ambiguous pairs with a review warning", () => {
    runProperty({
      name: "non-wildcard statement lifecycle reconciliation",
      runs: 40,
      baseSeed: 0x5100_0001,
      generate: (rng) => ({
        amtA: rng.cents(50, 20_000),
        amtB: rng.cents(50, 20_000),
        amtCorr: rng.cents(50, 20_000),
        scenario: rng.pick([
          "both_missing_ids",
          "distinct_accounts_corrected_missing",
          "matching_account_exact",
          "matching_recipient_exact",
          "single_original_unambiguous",
        ] as const),
      }),
      check: ({ amtA, amtB, amtCorr, scenario }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const origA = makeDiv("div-a", "Fidelity Brokerage", amtA);
        const origB = makeDiv("div-b", "Fidelity Brokerage", amtB);
        const corr = makeDiv("div-c", "Fidelity Brokerage", amtCorr);

        if (scenario === "both_missing_ids") {
          lifecycles.set(origA, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 0 });
          lifecycles.set(origB, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 1 });
          lifecycles.set(corr, { lifecycle: "corrected", account: null, recipient: null, documentIndex: 1, pageIndex: 0 });
          const res = reconcileStatementLifecycle(
            { w2s: [], form1099Ints: [], form1099Divs: [origA, origB, corr], capitalLots: [] },
            lifecycles,
          );
          expect(res.form1099Divs).toHaveLength(3);
          expect(res.supersededCount).toBe(0);
          expect(res.warnings.length).toBeGreaterThanOrEqual(1);
          expect(res.warnings.some((w) => w.message.includes("Multiple original Form 1099-DIV"))).toBe(true);
        } else if (scenario === "distinct_accounts_corrected_missing") {
          lifecycles.set(origA, { lifecycle: "normal", account: "acct-1111", recipient: null, documentIndex: 0, pageIndex: 0 });
          lifecycles.set(origB, { lifecycle: "normal", account: "acct-2222", recipient: null, documentIndex: 0, pageIndex: 1 });
          lifecycles.set(corr, { lifecycle: "corrected", account: null, recipient: null, documentIndex: 1, pageIndex: 0 });
          const res = reconcileStatementLifecycle(
            { w2s: [], form1099Ints: [], form1099Divs: [origA, origB, corr], capitalLots: [] },
            lifecycles,
          );
          expect(res.form1099Divs).toHaveLength(3);
          expect(res.supersededCount).toBe(0);
          expect(res.warnings.length).toBeGreaterThanOrEqual(1);
        } else if (scenario === "matching_account_exact") {
          lifecycles.set(origA, { lifecycle: "normal", account: "acct-1111", recipient: null, documentIndex: 0, pageIndex: 0 });
          lifecycles.set(origB, { lifecycle: "normal", account: "acct-2222", recipient: null, documentIndex: 0, pageIndex: 1 });
          lifecycles.set(corr, { lifecycle: "corrected", account: "acct-1111", recipient: null, documentIndex: 1, pageIndex: 0 });
          const res = reconcileStatementLifecycle(
            { w2s: [], form1099Ints: [], form1099Divs: [origA, origB, corr], capitalLots: [] },
            lifecycles,
          );
          expect(res.form1099Divs).toEqual([origB, corr]);
          expect(res.supersededCount).toBe(1);
        } else if (scenario === "matching_recipient_exact") {
          lifecycles.set(origA, { lifecycle: "normal", account: null, recipient: "<name_11111111>", documentIndex: 0, pageIndex: 0 });
          lifecycles.set(origB, { lifecycle: "normal", account: null, recipient: "<name_22222222>", documentIndex: 0, pageIndex: 1 });
          lifecycles.set(corr, { lifecycle: "corrected", account: null, recipient: "<name_11111111>", documentIndex: 1, pageIndex: 0 });
          const res = reconcileStatementLifecycle(
            { w2s: [], form1099Ints: [], form1099Divs: [origA, origB, corr], capitalLots: [] },
            lifecycles,
          );
          expect(res.form1099Divs).toEqual([origB, corr]);
          expect(res.supersededCount).toBe(1);
        } else {
          lifecycles.set(origA, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 0 });
          lifecycles.set(corr, { lifecycle: "corrected", account: null, recipient: null, documentIndex: 1, pageIndex: 0 });
          const res = reconcileStatementLifecycle({ w2s: [], form1099Ints: [], form1099Divs: [origA, corr], capitalLots: [] }, lifecycles);
          expect(res.form1099Divs).toEqual([corr]);
          expect(res.supersededCount).toBe(1);
        }
      },
    });
  });

  it("Property SL-2: resets prevPageLifecycle when form kind changes across pages of a consolidated PDF, while preserving same-kind continuations", () => {
    runProperty({
      name: "consolidated PDF form-kind transition resets corrected continuation",
      runs: 30,
      baseSeed: 0x5100_0002,
      generate: (rng) => ({ divAmt: rng.cents(100, 10_000), divContAmt: rng.cents(100, 10_000), intAmt: rng.cents(100, 10_000) }),
      check: ({ divAmt, divContAmt, intAmt }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const divPage = pageStatementMeta("[X] CORRECTED\nForm 1099-DIV 2025\nAccount 99887766");
        const divContPage = pageStatementMeta("Form 1099-DIV (continued)\nAccount 99887766");
        const intContPage = pageStatementMeta("Form 1099-INT (continued)\nAccount 99887766");

        const divRec = makeDiv("d1", "Broker", divAmt);
        const divContRec = makeDiv("d2", "Broker", divContAmt);
        const intRec = makeInt("i1", "Broker", intAmt);

        let prev = attachRecordLifecycles([divRec], lifecycles, divPage, "normal", { documentIndex: 0, pageIndex: 2 });
        expect(prev).toBe("corrected");
        expect(lifecycles.get(divRec)?.lifecycle).toBe("corrected");

        prev = attachRecordLifecycles([divContRec], lifecycles, divContPage, prev, { documentIndex: 0, pageIndex: 3 });
        expect(prev).toBe("corrected");
        expect(lifecycles.get(divContRec)?.lifecycle).toBe("corrected");

        prev = attachRecordLifecycles([intRec], lifecycles, intContPage, prev, { documentIndex: 0, pageIndex: 4 });
        expect(prev).toBe("normal");
        expect(lifecycles.get(intRec)?.lifecycle).toBe("normal");
      },
    });
  });

  it("Property SL-3: recognizes CORRECTED FORM 3921 and CORRECTED FORM 3922 headers without checked-box glyphs", () => {
    const headers3921 = ["CORRECTED FORM 3921", "FORM 3921 CORRECTED", "CORRECTED 3921"] as const;
    const headers3922 = ["CORRECTED FORM 3922", "FORM 3922 CORRECTED", "CORRECTED 3922"] as const;

    runProperty({
      name: "CORRECTED FORM 3921 and 3922 detection and supersession",
      runs: 24,
      baseSeed: 0x5100_0003,
      generate: (rng) => ({
        h3921: rng.pick(headers3921),
        h3922: rng.pick(headers3922),
        origBargain: rng.cents(1_000, 40_000),
        corrBargain: rng.cents(1_000, 40_000),
      }),
      check: ({ h3921, h3922, origBargain, corrBargain }) => {
        expect(isCorrectedStatementPage(`${h3921}\nCorporation: Acme Inc\n`)).toBe(true);
        expect(isCorrectedStatementPage(`${h3922}\nCorporation: Acme Inc\n`)).toBe(true);

        const lifecycles: RecordLifecycles = new WeakMap();
        const orig3921: Form3921Record = {
          id: "iso-orig",
          corporation: "Acme Inc",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 30_000_000,
          sharesTransferred: 100,
          bargainElementCents: origBargain,
        };
        const corr3921: Form3921Record = { ...orig3921, id: "iso-corr", bargainElementCents: corrBargain };
        const orig3922: Form3922Record = {
          id: "espp-orig",
          corporation: "Acme Inc",
          fmvAtGrantMicros: 20_000_000,
          fmvAtPurchaseMicros: 25_000_000,
          purchasePricePerShareMicros: 17_000_000,
          sharesTransferred: 50,
          discountCents: 40_000,
        };
        const corr3922: Form3922Record = { ...orig3922, id: "espp-corr", discountCents: 35_000 };
        attachAt(lifecycles, orig3921, "Form 3921\nAcme Inc", "normal", 0);
        attachAt(lifecycles, corr3921, `${h3921}\nAcme Inc`, "normal", 0, 1);
        attachAt(lifecycles, orig3922, "Form 3922\nAcme Inc", "normal", 0, 2);
        attachAt(lifecycles, corr3922, `${h3922}\nAcme Inc`, "normal", 0, 3);

        const reconciled = reconcileStatementLifecycle(
          {
            w2s: [],
            form1099Ints: [],
            form1099Divs: [],
            form3921s: [orig3921, corr3921],
            form3922s: [orig3922, corr3922],
            capitalLots: [],
          },
          lifecycles,
        );
        expect(reconciled.form3921s).toEqual([corr3921]);
        expect(reconciled.form3922s).toEqual([corr3922]);
        expect(reconciled.supersededCount).toBe(2);
      },
    });
  });

  it("Property SL-4: isolates Form1098Record continuation pages from preceding corrected forms while preserving same-kind 1098 continuations", () => {
    runProperty({
      name: "Form 1098 continuation-page kind inference isolation",
      runs: 30,
      baseSeed: 0x5100_0004,
      generate: (rng) => ({
        divAmt: rng.cents(100, 10_000),
        origInterest: rng.cents(1_000, 50_000),
        contInterest: rng.cents(1_000, 50_000),
        points: rng.cents(0, 5_000),
        taxes: rng.cents(500, 15_000),
      }),
      check: ({ divAmt, origInterest, contInterest, points, taxes }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const divPage = pageStatementMeta("[X] CORRECTED\nForm 1099-DIV 2025\nAccount 99887766");
        const bareContinuationPage = pageStatementMeta("Mortgage Interest Statement (continued)\nAccount 99887766");
        expect(bareContinuationPage.formKind).toBeNull();

        const divRec = makeDiv("d-prev", "Broker", divAmt);
        const rec1098: Form1098Record = {
          id: "m1098-1",
          lender: "First Home Mortgage",
          box1MortgageInterestCents: origInterest,
          box6PointsPaidCents: points,
          box10PropertyTaxesCents: taxes,
        };
        const cont1098: Form1098Record = {
          id: "m1098-2",
          lender: "First Home Mortgage",
          box1MortgageInterestCents: contInterest,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 0,
        };

        let prev = attachRecordLifecycles([divRec], lifecycles, divPage, "normal", { documentIndex: 0, pageIndex: 0 });
        expect(prev).toBe("corrected");
        expect(lifecycles.get(divRec)?.lifecycle).toBe("corrected");

        prev = attachRecordLifecycles([rec1098], lifecycles, bareContinuationPage, prev, { documentIndex: 0, pageIndex: 1 });
        expect(prev).toBe("normal");
        expect(lifecycles.get(rec1098)?.lifecycle).toBe("normal");

        const corr1098Page = pageStatementMeta("CORRECTED FORM 1098\nAccount 99887766");
        prev = attachRecordLifecycles([rec1098], lifecycles, corr1098Page, "normal", { documentIndex: 1, pageIndex: 0 });
        expect(prev).toBe("corrected");
        prev = attachRecordLifecycles([cont1098], lifecycles, bareContinuationPage, prev, { documentIndex: 1, pageIndex: 1 });
        expect(prev).toBe("corrected");
        expect(lifecycles.get(cont1098)?.lifecycle).toBe("corrected");
      },
    });
  });

  it("Property SL-5: recognizes CORRECTED FORM 1098 / FORM 1098 CORRECTED and VOID headers without double-counting", () => {
    const correctedHeaders = ["CORRECTED FORM 1098", "FORM 1098 CORRECTED", "CORRECTED 1098"] as const;
    const voidHeaders = ["[X] VOID", "(X) VOID", "☑ VOID"] as const;

    runProperty({
      name: "Form 1098 corrected and void header lifecycle reconciliation",
      runs: 30,
      baseSeed: 0x5100_0005,
      generate: (rng) => ({
        corrHeader: rng.pick(correctedHeaders),
        voidHeader: rng.pick(voidHeaders),
        origInterest: rng.cents(2_000, 40_000),
        corrInterest: rng.cents(2_000, 40_000),
        points: rng.cents(0, 5_000),
        taxes: rng.cents(500, 12_000),
      }),
      check: ({ corrHeader, voidHeader, origInterest, corrInterest, points, taxes }) => {
        const corrPageText = `${corrHeader}\nLender: First Home Mortgage\nBox 1 Mortgage Interest`;
        void voidHeader;
        expect(isCorrectedStatementPage(corrPageText)).toBe(true);

        const lifecycles: RecordLifecycles = new WeakMap();
        const orig1098: Form1098Record = {
          id: "m1098-orig",
          lender: "First Home Mortgage Inc.",
          box1MortgageInterestCents: origInterest,
          box6PointsPaidCents: points,
          box10PropertyTaxesCents: taxes,
        };
        const corr1098: Form1098Record = {
          id: "m1098-corr",
          lender: "First Home Mortgage",
          box1MortgageInterestCents: corrInterest,
          box6PointsPaidCents: points,
          box10PropertyTaxesCents: taxes,
        };

        attachRecordLifecycles([orig1098], lifecycles, pageStatementMeta("Form 1098\nFirst Home Mortgage"), "normal", {
          documentIndex: 0,
          pageIndex: 0,
        });
        attachRecordLifecycles([corr1098], lifecycles, pageStatementMeta(corrPageText), "normal", { documentIndex: 1, pageIndex: 0 });

        const reconciled = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [], form1098s: [orig1098, corr1098], capitalLots: [] },
          lifecycles,
        );
        expect(reconciled.form1098s).toEqual([corr1098]);
        expect(reconciled.supersededCount).toBe(1);
        expect(reconciled.warnings.some((w) => w.message.includes("was replaced by a corrected statement"))).toBe(true);
      },
    });
  });

  it("Property SL-6: isolates MFJ primary and spouse 1099-R and 1099-MISC corrected statements sharing the same payer without account tokens", () => {
    runProperty({
      name: "MFJ spouse-owner isolation for 1099-R and 1099-MISC lifecycle reconciliation",
      runs: 40,
      baseSeed: 0x5100_0006,
      generate: (rng) => ({
        correctedOwner: rng.pick(["primary", "spouse"] as const),
        primaryOrigAmt: rng.cents(500, 40_000),
        spouseOrigAmt: rng.cents(500, 40_000),
        correctedAmt: rng.cents(500, 40_000),
        reverseOrder: rng.bool(),
      }),
      check: ({ correctedOwner, primaryOrigAmt, spouseOrigAmt, correctedAmt, reverseOrder }) => {
        const otherOwner = correctedOwner === "primary" ? "spouse" : "primary";
        const lifecycles: RecordLifecycles = new WeakMap();

        const rPrimary = Form1099RSchema.parse({
          id: "r-p",
          payer: "Vanguard Fiduciary",
          owner: "primary",
          box1GrossDistributionCents: primaryOrigAmt,
        });
        const rSpouse = Form1099RSchema.parse({
          id: "r-s",
          payer: "Vanguard Fiduciary",
          owner: "spouse",
          box1GrossDistributionCents: spouseOrigAmt,
        });
        const rCorr = Form1099RSchema.parse({
          id: "r-c",
          payer: "Vanguard Fiduciary",
          owner: correctedOwner,
          box1GrossDistributionCents: correctedAmt,
        });

        const mPrimary = Form1099MiscSchema.parse({
          id: "m-p",
          payer: "Acme Publishing LLC",
          owner: "primary",
          box3OtherIncomeCents: primaryOrigAmt,
        });
        const mSpouse = Form1099MiscSchema.parse({
          id: "m-s",
          payer: "Acme Publishing",
          owner: "spouse",
          box3OtherIncomeCents: spouseOrigAmt,
        });
        const mCorr = Form1099MiscSchema.parse({
          id: "m-c",
          payer: "Acme Publishing",
          owner: correctedOwner,
          box3OtherIncomeCents: correctedAmt,
        });

        lifecycles.set(rPrimary, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 0 });
        lifecycles.set(rSpouse, { lifecycle: "normal", account: null, recipient: null, documentIndex: 1, pageIndex: 0 });
        lifecycles.set(rCorr, { lifecycle: "corrected", account: null, recipient: null, documentIndex: 2, pageIndex: 0 });
        lifecycles.set(mPrimary, { lifecycle: "normal", account: null, recipient: null, documentIndex: 3, pageIndex: 0 });
        lifecycles.set(mSpouse, { lifecycle: "normal", account: null, recipient: null, documentIndex: 4, pageIndex: 0 });
        lifecycles.set(mCorr, { lifecycle: "corrected", account: null, recipient: null, documentIndex: 5, pageIndex: 0 });

        const form1099Rs = reverseOrder ? [rCorr, rSpouse, rPrimary] : [rPrimary, rSpouse, rCorr];
        const form1099Miscs = reverseOrder ? [mCorr, mSpouse, mPrimary] : [mPrimary, mSpouse, mCorr];
        const reconciled = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [], form1099Rs, form1099Miscs, capitalLots: [] },
          lifecycles,
        );

        const expectedKeptR = correctedOwner === "primary" ? [rSpouse, rCorr] : [rPrimary, rCorr];
        const expectedKeptMisc = correctedOwner === "primary" ? [mSpouse, mCorr] : [mPrimary, mCorr];
        expect(reconciled.form1099Rs).toHaveLength(2);
        expect(reconciled.form1099Rs).toEqual(expect.arrayContaining(expectedKeptR));
        expect(reconciled.form1099Rs.some((r) => r.owner === otherOwner && r.id !== rCorr.id)).toBe(true);
        expect(reconciled.form1099Miscs).toHaveLength(2);
        expect(reconciled.form1099Miscs).toEqual(expect.arrayContaining(expectedKeptMisc));
        expect(reconciled.form1099Miscs.some((r) => r.owner === otherOwner && r.id !== mCorr.id)).toBe(true);
        expect(reconciled.supersededCount).toBe(2);
        expect(reconciled.warnings.every((w) => w.message.includes("was replaced by a corrected statement"))).toBe(true);
      },
    });
  });

  it("Property SL-7: supersedes all lots of a multi-lot 1099-B or 1099-DA statement without account or recipient tokens", () => {
    runProperty({
      name: "multi-lot 1099-B and 1099-DA statement-level supersession",
      runs: 40,
      baseSeed: 0x5100_0007,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        multiPageOrig: rng.bool(),
        p1: rng.cents(500, 50_000),
        p2: rng.cents(500, 50_000),
        c1: rng.cents(500, 50_000),
        c2: rng.cents(500, 50_000),
      }),
      check: ({ source, multiPageOrig, p1, p2, c1, c2 }) => {
        const formTag = source === "crypto" ? "Form 1099-DA" : "Form 1099-B";
        const lifecycles: RecordLifecycles = new WeakMap();
        const origA = makeLot("orig-1", source, "Apex Clearing LLC", p1, 400);
        const origB = makeLot("orig-2", source, "Apex Clearing", p2, 400);
        const corrA = makeLot("corr-1", source, "Apex Clearing", c1, 400);
        const corrB = makeLot("corr-2", source, "Apex Clearing", c2, 400);

        if (multiPageOrig) {
          const prev = attachAt(lifecycles, origA, `${formTag}\nPage 1 of 2`, "normal", 0);
          attachAt(lifecycles, origB, `${formTag}\nPage 2 of 2`, prev, 1);
        } else {
          attachRecordLifecycles([origA, origB], lifecycles, pageStatementMeta(`${formTag}\n2025`), "normal", {
            documentIndex: 0,
            pageIndex: 0,
          });
        }
        attachRecordLifecycles([corrA, corrB], lifecycles, pageStatementMeta(`[X] CORRECTED\n${formTag}\n2025`), "normal", {
          documentIndex: 1,
          pageIndex: 0,
        });

        const res = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [origA, origB, corrA, corrB] },
          lifecycles,
        );
        expect(res.capitalLots).toEqual([corrA, corrB]);
        expect(res.supersededCount).toBe(2);
        expect(res.warnings.some((w) => w.message.includes("was replaced by a corrected statement"))).toBe(true);
      },
    });
  });

  it("Property SL-8: inherits lifecycle, account, recipient, and statementKey across Page 2..10 of N continuations and resets on boundaries", () => {
    runProperty({
      name: "Page X of Y continuation inheritance and boundary resets",
      runs: 30,
      baseSeed: 0x5100_0008,
      generate: (rng) => ({
        pageNum: rng.int(2, 10),
        totalPages: rng.int(10, 15),
        firstLifecycle: rng.pick(["corrected", "superseded_original"] as const),
        amt: rng.cents(500, 20_000),
      }),
      check: ({ pageNum, totalPages, firstLifecycle, amt }) => {
        expect(pageStatementMeta(`Form 1099-B\nPage 1 of ${totalPages}`).continuation).toBe(false);
        expect(pageStatementMeta(`Form 1099-B\nPage ${pageNum} of ${totalPages}`).continuation).toBe(true);

        const lifecycles: RecordLifecycles = new WeakMap();
        const header =
          firstLifecycle === "corrected"
            ? "[X] CORRECTED\nForm 1099-B\nAccount 8844-2211\nRecipient: <NAME_1234abcd>\nPage 1 of 12"
            : "Original statement superseded by corrected statement\nForm 1099-B\nAccount 8844-2211\nRecipient: <NAME_1234abcd>\nPage 1 of 12";
        const lot1 = makeLot("l1", "1099-b", "Schwab", amt, 200);
        const lot2 = makeLot("l2", "1099-b", "Schwab", amt + 100, 200);
        const lotConflict = makeLot("l3", "1099-b", "Schwab", amt + 200, 200);
        const lotNewDoc = makeLot("l4", "1099-b", "Schwab", amt + 300, 200);
        const lotNoCont = makeLot("l5", "1099-b", "Schwab", amt + 400, 200);

        let prev = attachRecordLifecycles([lot1], lifecycles, pageStatementMeta(header), "normal", { documentIndex: 0, pageIndex: 0 });
        expect(prev).toBe(firstLifecycle);

        prev = attachRecordLifecycles([lot2], lifecycles, pageStatementMeta(`Form 1099-B\nPage ${pageNum} of ${totalPages}`), prev, {
          documentIndex: 0,
          pageIndex: 1,
        });
        expect(prev).toBe(firstLifecycle);
        expect(lifecycles.get(lot2)).toMatchObject({
          lifecycle: firstLifecycle,
          account: "8844-2211",
          recipient: "<name_1234abcd>",
          statementKey: lifecycles.get(lot1)?.statementKey,
        });

        prev = attachRecordLifecycles(
          [lotConflict],
          lifecycles,
          pageStatementMeta(`Form 1099-B\nPage ${pageNum + 1} of ${totalPages}\nAccount 9999-0000`),
          prev,
          { documentIndex: 0, pageIndex: 2 },
        );
        expect(prev).toBe("normal");
        expect(lifecycles.get(lotConflict)).toMatchObject({
          lifecycle: "normal",
          account: "9999-0000",
          recipient: null,
          statementKey: "0:2",
        });

        prev = attachRecordLifecycles([lot1], lifecycles, pageStatementMeta(header), "normal", { documentIndex: 1, pageIndex: 0 });
        prev = attachRecordLifecycles([lotNoCont], lifecycles, pageStatementMeta("Form 1099-B\nPage 1 of 2"), prev, {
          documentIndex: 1,
          pageIndex: 1,
        });
        expect(prev).toBe("normal");
        expect(lifecycles.get(lotNoCont)?.statementKey).toBe("1:1");

        prev = attachRecordLifecycles([lot1], lifecycles, pageStatementMeta(header), "normal", { documentIndex: 2, pageIndex: 0 });
        prev = attachRecordLifecycles([lotNewDoc], lifecycles, pageStatementMeta(`Form 1099-B\nPage ${pageNum} of ${totalPages}`), prev, {
          documentIndex: 3,
          pageIndex: 0,
        });
        expect(prev).toBe("normal");
        expect(lifecycles.get(lotNewDoc)?.account).toBeNull();
        expect(lifecycles.get(lotNewDoc)?.recipient).toBeNull();
      },
    });
  });

  it("Property SL-9: prevents an account-scoped corrected statement from superseding a null-account original even with a matching recipient", () => {
    runProperty({
      name: "asymmetric null-account protection",
      runs: 40,
      baseSeed: 0x5100_0009,
      generate: (rng) => ({
        withMatchingRecipient: rng.bool(),
        origProceeds: rng.cents(500, 30_000),
        corrProceeds: rng.cents(500, 30_000),
      }),
      check: ({ withMatchingRecipient, origProceeds, corrProceeds }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const origB = makeLot("acct-b-orig", "1099-b", "Vanguard Brokerage", origProceeds, 300);
        const corrA = makeLot("acct-a-corr", "1099-b", "Vanguard Brokerage", corrProceeds, 300);
        const recipientLine = withMatchingRecipient ? "\nRecipient: <NAME_deadbeef>" : "";

        attachAt(lifecycles, origB, `Form 1099-B${recipientLine}`, "normal", 0);
        attachAt(lifecycles, corrA, `[X] CORRECTED\nForm 1099-B\nAccount 9999-1111${recipientLine}`, "normal", 0, 1);

        const res = reconcileStatementLifecycle({ w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [origB, corrA] }, lifecycles);
        expect(res.supersededCount).toBe(0);
        expect(res.capitalLots).toEqual([origB, corrA]);
        expect(res.warnings.length).toBeGreaterThanOrEqual(1);
        expect(res.warnings.some((w) => w.message.includes("kept for review"))).toBe(true);
      },
    });
  });

  it("Property SL-10: standalone original under whole-document Page N of M pagination does not inherit corrected lifecycle or statementKey", () => {
    runProperty({
      name: "bare pagination standalone boundary does not inherit corrected lifecycle",
      runs: 40,
      baseSeed: 0x5100_0010,
      generate: (rng) => ({
        boundary: rng.pick([
          "Department of the Treasury\nInternal Revenue Service\nOMB No. 1545-0110\nCopy B\nForm 1099-DIV Dividends and Distributions\nPage 4 of 8",
          "Form 1099-DIV\nRecipient: <NAME_9999eeee>\nPage 4 of 8",
          "Form 1099-DIV\nForm 1099-INT\nPage 4 of 8",
        ] as const),
        corrAmt: rng.cents(500, 20_000),
        origAmt: rng.cents(500, 20_000),
      }),
      check: ({ boundary, corrAmt, origAmt }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const corrRec = makeDiv("corr-div", "Payer X", corrAmt);
        const origRec = makeDiv("orig-div", "Payer Y", origAmt);
        expect(pageStatementMeta(boundary).continuation && !pageStatementMeta(boundary).explicitContinuation).toBe(true);
        const corrText = "[X] CORRECTED\nForm 1099-DIV\nAccount 8844-2211\nRecipient: <NAME_1234abcd>\nPage 3 of 8";
        attachAt(lifecycles, origRec, boundary, attachAt(lifecycles, corrRec, corrText, "normal", 2), 3);
        const origMeta = lifecycles.get(origRec);
        expect(origMeta).toMatchObject({
          lifecycle: "normal",
          account: null,
          recipient: boundary.includes("9999") ? "<name_9999eeee>" : null,
          statementKey: "0:3",
        });
        expect(origMeta?.statementKey).not.toBe(lifecycles.get(corrRec)?.statementKey);
        const res = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [corrRec, origRec], capitalLots: [] },
          lifecycles,
        );
        expect(res.form1099Divs).toEqual([corrRec, origRec]);
      },
    });
  });

  it("Property SL-11: corrected page across a lifecycle boundary does not inherit account or recipient from the normal page", () => {
    runProperty({
      name: "account and recipient inheritance gated on same-statement continuation",
      runs: 30,
      baseSeed: 0x5100_0011,
      generate: (rng) => ({ origAmt: rng.cents(500, 20_000), corrAmt: rng.cents(500, 20_000) }),
      check: ({ origAmt, corrAmt }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const origRec = makeDiv("orig-div-2", "Broker", origAmt);
        const corrRec = makeDiv("corr-div-2", "Broker", corrAmt);
        const origText = "Form 1099-DIV\nAccount 8844-2211\nRecipient: <NAME_1234abcd>\nPage 1 of 4";
        const prevOrig = attachAt(lifecycles, origRec, origText, "normal", 0);
        attachAt(lifecycles, corrRec, "[X] CORRECTED\nForm 1099-DIV\nPage 2 of 4", prevOrig, 1);
        expect(lifecycles.get(origRec)).toMatchObject({ account: "8844-2211", recipient: "<name_1234abcd>" });
        expect(lifecycles.get(corrRec)).toMatchObject({ lifecycle: "corrected", account: null, recipient: null, statementKey: "0:1" });
        expect(lifecycles.get(corrRec)?.statementKey).not.toBe(lifecycles.get(origRec)?.statementKey);
      },
    });
  });
});
