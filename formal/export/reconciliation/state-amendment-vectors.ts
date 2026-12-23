import { CA_540_AMENDED_CHECKBOX, CA_SCHX_FIELDS, IL_1040X_FIELDS, mapCaSchXFields, mapIl1040XFields } from "../../../src/export/amendments/state-amendment-ca-il-maps.js";
import { MD_502X_FIELDS, mapMd502XFields } from "../../../src/export/amendments/state-amendment-md-map.js";
import { NJ_1040X_FIELDS, mapNj1040XFields } from "../../../src/export/amendments/state-amendment-nj-map.js";
import { NY_IT201X_FIELDS, mapNyIt201XFields } from "../../../src/export/amendments/state-amendment-ny-nj-maps.js";
import { NC_D400_AMENDED_FIELDS, PA_40X_FIELDS, PA_40_AMENDED_CHECKBOX, mapNcD400AmendedFields, mapNcScheduleAmFields, mapPa40XFields } from "../../../src/export/amendments/state-amendment-pa-nc-maps.js";
import { generateAmendmentPacket } from "../../../src/export/f1040x-fields.js";
import { ME_1040ME_FIELDS, mapMe1040meFields } from "../../../src/export/states/me-mo-field-maps.js";
import { MO_MO1040_FIELDS, mapMoMo1040Fields } from "../../../src/export/states/mo-field-map.js";
import { MS_80105_FIELDS, mapMs80105Fields } from "../../../src/export/states/ms-field-map.js";
import { OK_511_FIELDS, mapOk511Fields } from "../../../src/export/states/ok-sc-wv-field-maps.js";
import { NC_D400_FIELDS } from "../../../src/export/states/state-field-maps.js";
import { TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { mustGet } from "./shared.js";
import { STATE_AMENDMENT_CONTRACTS } from "./state-amendment-contracts-a.js";
import { type StateAmendmentPdfVector, assertAmendmentNet, assertStatusCheckbox, compileStateAmendmentContract, dedicatedAmendmentPacket, readDollarInt, readStateAmendmentReadback, stateAmendmentDraft, verifyStateAmendmentMappedReadback } from "./state-amendment-helpers.js";
import { PDFDocument, ParseSpeeds } from "pdf-lib";

export const STATE_AMENDMENT_PDF_VECTORS: readonly StateAmendmentPdfVector[] = [
  ...STATE_AMENDMENT_CONTRACTS.flatMap(compileStateAmendmentContract),
  {
    label: "ME Form 1040ME (Amended)",
    stateCode: "ME",
    expectedTemplates: [],
    extraStateTemplates: ["me_1040me"],
    run: async (loadTemplate) => {
      const { corrected, packet, settlement, netDollars, form } = await dedicatedAmendmentPacket("ME", loadTemplate);
      const after = calculateReturn(corrected);
      const expected = mapMe1040meFields(corrected, after.state, after, undefined, {
        isAmended: true,
        priorPaidCents: settlement.priorPaidCents,
        priorOverpaymentCents: settlement.priorOverpaymentCents,
        explanation: packet.report.explanation,
      });
      const rb = readStateAmendmentReadback(form, "me_1040me.");
      const checked = verifyStateAmendmentMappedReadback("ME Form 1040ME (Amended)", expected, rb);
      assertStatusCheckbox(rb, ME_1040ME_FIELDS.amendedCheckbox, true, "ME Form 1040ME");
      assertAmendmentNet(
        "ME Form 1040ME",
        readDollarInt(rb, ME_1040ME_FIELDS.refund, "ME") - readDollarInt(rb, ME_1040ME_FIELDS.amountDue, "ME"),
        netDollars,
      );
      return checked + 2;
    },
  },
  {
    label: "MO Form MO-1040 (Amended)",
    stateCode: "MO",
    expectedTemplates: [],
    extraStateTemplates: ["mo_1040"],
    run: async (loadTemplate) => {
      const { corrected, packet, sp, doc, settlement, netDollars, form } = await dedicatedAmendmentPacket("MO", loadTemplate);
      if (sp.pageCount !== 6 || doc.getPageCount() !== 6) {
        throw new Error(`MO Form MO-1040 expected 6 pages, got sp=${sp.pageCount}, doc=${doc.getPageCount()}`);
      }
      const after = calculateReturn(corrected);
      const expected = mapMoMo1040Fields(corrected, after.state, after, undefined, {
        isAmended: true,
        priorPaidCents: settlement.priorPaidCents,
        priorOverpaymentCents: settlement.priorOverpaymentCents,
        explanation: packet.report.explanation,
      });
      const rb = readStateAmendmentReadback(form, "mo_1040.");
      const checked = verifyStateAmendmentMappedReadback("MO Form MO-1040 (Amended)", expected, rb);
      assertStatusCheckbox(rb, MO_MO1040_FIELDS.amendedCheckbox, true, "MO Form MO-1040");
      assertAmendmentNet(
        "MO Form MO-1040",
        readDollarInt(rb, MO_MO1040_FIELDS.refund, "MO") - readDollarInt(rb, MO_MO1040_FIELDS.amountDue, "MO"),
        netDollars,
      );
      return checked + 3;
    },
  },
  {
    label: "OK Form 511 (Amended)",
    stateCode: "OK",
    expectedTemplates: [],
    extraStateTemplates: ["ok_511"],
    run: async (loadTemplate) => {
      const { corrected, packet, sp, doc, settlement, netDollars, form } = await dedicatedAmendmentPacket("OK", loadTemplate);
      if (sp.pageCount !== 5 || doc.getPageCount() !== 5) {
        throw new Error(`OK Form 511 expected 5 pages, got sp=${sp.pageCount}, doc=${doc.getPageCount()}`);
      }
      const after = calculateReturn(corrected);
      const expected = mapOk511Fields(corrected, after.state, after, undefined, {
        isAmended: true,
        priorPaidCents: settlement.priorPaidCents,
        priorOverpaymentCents: settlement.priorOverpaymentCents,
        explanation: packet.report.explanation,
      });
      const rb = readStateAmendmentReadback(form, "ok_511.");
      const checked = verifyStateAmendmentMappedReadback("OK Form 511 (Amended)", expected, rb);
      assertStatusCheckbox(rb, OK_511_FIELDS.amendedCheckbox, true, "OK Form 511");
      assertAmendmentNet(
        "OK Form 511",
        readDollarInt(rb, OK_511_FIELDS.refund38, "OK") - readDollarInt(rb, OK_511_FIELDS.totalDue42, "OK"),
        netDollars,
      );
      return checked + 3;
    },
  },
  {
    label: "MS Form 80-105 (Amended)",
    stateCode: "MS",
    expectedTemplates: [],
    extraStateTemplates: ["ms_80105"],
    run: async (loadTemplate) => {
      const { corrected, packet, sp, doc, settlement, netDollars, form } = await dedicatedAmendmentPacket("MS", loadTemplate);
      if (sp.pageCount !== 4 || doc.getPageCount() !== 4) {
        throw new Error(`MS Form 80-105 expected 4 pages, got sp=${sp.pageCount}, doc=${doc.getPageCount()}`);
      }
      const after = calculateReturn(corrected);
      const expected = mapMs80105Fields(corrected, after.state, after, undefined, {
        isAmended: true,
        priorPaidCents: settlement.priorPaidCents,
        priorOverpaymentCents: settlement.priorOverpaymentCents,
        explanation: packet.report.explanation,
      });
      const rb = readStateAmendmentReadback(form, "ms_80105.");
      const { [MS_80105_FIELDS.amendedExplanation1]: _exp, ...exactText } = expected.text;
      const checked = verifyStateAmendmentMappedReadback("MS Form 80-105 (Amended)", { ...expected, text: exactText }, rb);
      if (!(rb.text[MS_80105_FIELDS.amendedExplanation1] ?? "").startsWith("Correction category: income")) {
        throw new Error(`MS Form 80-105 explanation mismatch: "${rb.text[MS_80105_FIELDS.amendedExplanation1]}"`);
      }
      assertStatusCheckbox(rb, MS_80105_FIELDS.amendedCheckbox, true, "MS Form 80-105");
      assertAmendmentNet(
        "MS Form 80-105",
        readDollarInt(rb, MS_80105_FIELDS.refund, "MS") - readDollarInt(rb, MS_80105_FIELDS.totalDue, "MS"),
        netDollars,
      );
      return checked + 4;
    },
  },
  {
    label: "CA Schedule X + CA 540 amended packet ($1,500 interest increase)",
    stateCode: "CA",
    expectedTemplates: ["ca_schx"],
    extraStateTemplates: ["ca_540"],
    run: async (loadTemplate) => {
      const original = TaxReturnInputSchema.parse(
        stateAmendmentDraft("CA", { form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 100_000 }] }),
      );
      const corrected = TaxReturnInputSchema.parse(
        stateAmendmentDraft("CA", { form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 250_000 }] }),
      );
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { CA: { paidCents: 50_000, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        loadTemplate,
      );
      const sp = mustGet(packet.statePackets.find((p) => p.code === "CA"), "CA state packet");
      if (sp.tier !== "official" || sp.fallback) {
        throw new Error(`CA amendment packet fell back to ${sp.tier}: ${sp.fallbackReason ?? "unknown"}`);
      }
      const after = calculateReturn(corrected);
      const reportState = mustGet(packet.report.states.find((s) => s.code === "CA"), "CA amendment report");
      const expected = mapCaSchXFields(after.state, reportState, packet.report);
      const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const readback = readStateAmendmentReadback(doc.getForm(), "ca_schx.");
      const checked = verifyStateAmendmentMappedReadback("CA Schedule X", expected, readback);
      const ca540Readback = readStateAmendmentReadback(doc.getForm(), "ca_540.");
      if (ca540Readback.checkboxes[CA_540_AMENDED_CHECKBOX]?.checked !== true) {
        throw new Error("CA 540 amended checkbox not checked");
      }
      if (readback.text[CA_SCHX_FIELDS.priorPaid] !== "500") {
        throw new Error(`CA Schedule X priorPaid expected 500, got ${readback.text[CA_SCHX_FIELDS.priorPaid]}`);
      }
      return checked + 1;
    },
  },
  {
    label: "NY IT-201-X NYC resident with refundable credits and overflow explanation",
    stateCode: "NY",
    expectedTemplates: ["ny_it201x"],
    run: async (loadTemplate) => {
      const deps = [
        {
          age: 5,
          qualifyingChildUnder17: true,
          tin: "work_ssn" as const,
          meetsCitizenshipRequirement: true,
          eicDetails: {
            firstName: "Ari",
            lastName: "Example",
            ssn: "000-00-0001",
            birthYear: 2020,
            relationship: "Child",
            monthsInUs: 12,
            qualifyingForEic: true,
            youngerChild: true,
          },
        },
      ];
      const base = stateAmendmentDraft("NY", {
        nyLocalResidency: { nycFullYearResident: true },
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "NYC Corp",
            box1WagesCents: 3_500_000,
            box2FedWithheldCents: 300_000,
            state: "NY",
            box16StateWagesCents: 3_500_000,
            box17StateWithheldCents: 180_000,
          },
        ],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: deps },
        earnedIncomeCredit: {
          qualifyingChildrenCount: 1,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
        },
      });
      const original = TaxReturnInputSchema.parse(base);
      const corrected = TaxReturnInputSchema.parse({
        ...base,
        form1099Ints: [{ id: "i1", payer: "Metro Bank", box1InterestCents: 120_000 }],
      });
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NY: { paidCents: 20_000, overpaymentCents: 5_000 } },
          reason: "income",
          confirmed: true,
        },
        loadTemplate,
      );
      const sp = mustGet(packet.statePackets.find((p) => p.code === "NY"), "NY state packet");
      if (sp.tier !== "official" || sp.fallback) {
        throw new Error(`NY amendment packet fell back to ${sp.tier}: ${sp.fallbackReason ?? "unknown"}`);
      }
      const after = calculateReturn(corrected);
      const reportState = mustGet(packet.report.states.find((s) => s.code === "NY"), "NY amendment report");
      const expected = mapNyIt201XFields(corrected, after.state, after, reportState, packet.report);
      const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const readback = readStateAmendmentReadback(doc.getForm(), "ny_it201x.");
      const checked = verifyStateAmendmentMappedReadback("NY IT-201-X", expected, readback);
      const nysTax = Number(readback.text[NY_IT201X_FIELDS.totalNyTax] ?? "0");
      const nycTax = Number(readback.text[NY_IT201X_FIELDS.totalLocalTaxes] ?? "0");
      const combinedTax = Number(readback.text[NY_IT201X_FIELDS.totalTaxesLine62] ?? "0");
      if (nycTax <= 0 || nysTax + nycTax !== combinedTax) {
        throw new Error(`NY IT-201-X tax separation failed: nys=${nysTax}, nyc=${nycTax}, combined=${combinedTax}`);
      }
      if (readback.text[NY_IT201X_FIELDS.explanation] !== "See attached statement") {
        throw new Error(`NY IT-201-X long explanation should route to worksheet, got "${readback.text[NY_IT201X_FIELDS.explanation]}"`);
      }
      return checked + 2;
    },
  },
  {
    label: "NJ-1040X additional refund with 4-page form slice (5 pages total)",
    stateCode: "NJ",
    expectedTemplates: ["nj_1040x"],
    run: async (loadTemplate) => {
      const original = TaxReturnInputSchema.parse(
        stateAmendmentDraft("NJ", {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Garden State LLC",
              box1WagesCents: 9_000_000,
              box2FedWithheldCents: 2_000_000,
              state: "NJ",
              box16StateWagesCents: 9_000_000,
              box17StateWithheldCents: 450_000,
            },
          ],
          form1099Ints: [{ id: "i1", payer: "NJ Bank", box1InterestCents: 2_000_000 }],
        }),
      );
      const corrected = TaxReturnInputSchema.parse(
        stateAmendmentDraft("NJ", {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Garden State LLC",
              box1WagesCents: 9_000_000,
              box2FedWithheldCents: 2_000_000,
              state: "NJ",
              box16StateWagesCents: 9_000_000,
              box17StateWithheldCents: 450_000,
            },
          ],
          form1099Ints: [],
        }),
      );
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NJ: { paidCents: 0, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        loadTemplate,
      );
      const sp = mustGet(packet.statePackets.find((p) => p.code === "NJ"), "NJ state packet");
      if (sp.tier !== "official" || sp.fallback) {
        throw new Error(`NJ refund packet fell back to ${sp.tier}: ${sp.fallbackReason ?? "unknown"}`);
      }
      if (sp.pageCount !== 5) {
        throw new Error(`NJ-1040X packet expected 5 pages (4 form + 1 worksheet), got ${sp.pageCount}`);
      }
      const before = calculateReturn(original);
      const after = calculateReturn(corrected);
      const reportState = mustGet(packet.report.states.find((s) => s.code === "NJ"), "NJ amendment report");
      const expected = mapNj1040XFields(corrected, before.state, after.state, reportState, packet.report);
      const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
      if (doc.getPageCount() !== 5) {
        throw new Error(`NJ-1040X PDF page count expected 5, got ${doc.getPageCount()}`);
      }
      const readback = readStateAmendmentReadback(doc.getForm(), "nj_1040x.");
      const checked = verifyStateAmendmentMappedReadback("NJ-1040X refund", expected, readback);
      if (Number(readback.text[NJ_1040X_FIELDS.overpaymentDollars] ?? "0") <= 0) {
        throw new Error(`NJ-1040X Line 71 overpayment expected > 0, got ${readback.text[NJ_1040X_FIELDS.overpaymentDollars]}`);
      }
      if (readback.text[NJ_1040X_FIELDS.refundDollars] !== readback.text[NJ_1040X_FIELDS.overpaymentDollars]) {
        throw new Error("NJ-1040X Line 72a refund must match Line 71 overpayment");
      }
      return checked + 2;
    },
  },
  {
    label: "NJ-1040X uncapped negative Line 69 when prior overpayment exceeds corrected payments",
    stateCode: "NJ",
    expectedTemplates: ["nj_1040x"],
    run: async (loadTemplate) => {
      const original = TaxReturnInputSchema.parse(stateAmendmentDraft("NJ", { form1099Ints: [] }));
      const corrected = TaxReturnInputSchema.parse(
        stateAmendmentDraft("NJ", { form1099Ints: [{ id: "i1", payer: "NJ Bank", box1InterestCents: 300_000 }] }),
      );
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NJ: { paidCents: 0, overpaymentCents: 400_000 } },
          reason: "income",
          confirmed: true,
        },
        loadTemplate,
      );
      const sp = mustGet(packet.statePackets.find((p) => p.code === "NJ"), "NJ state packet");
      if (sp.tier !== "official" || sp.fallback) {
        throw new Error(`NJ uncapped Line 69 packet fell back to ${sp.tier}: ${sp.fallbackReason ?? "unknown"}`);
      }
      const before = calculateReturn(original);
      const after = calculateReturn(corrected);
      const reportState = mustGet(packet.report.states.find((s) => s.code === "NJ"), "NJ amendment report");
      const expected = mapNj1040XFields(corrected, before.state, after.state, reportState, packet.report);
      const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const readback = readStateAmendmentReadback(doc.getForm(), "nj_1040x.");
      const checked = verifyStateAmendmentMappedReadback("NJ-1040X uncapped Line 69", expected, readback);
      const line54 = Number(readback.text[NJ_1040X_FIELDS.totalTaxAmendedDollars] ?? "0");
      const line69 = Number(readback.text[NJ_1040X_FIELDS.netPaymentsDollars] ?? "0");
      const line70 = Number(readback.text[NJ_1040X_FIELDS.amountOwedDollars] ?? "0");
      if (line69 >= 0 || line54 - line69 !== line70) {
        throw new Error(`NJ-1040X uncapped Line 69 reconciliation failed: line54=${line54}, line69=${line69}, line70=${line70}`);
      }
      return checked + 1;
    },
  },
  {
    label: "IL-1040-X gross 4.95% tax with EITC, CTC, and Step 11 checkboxes/radio",
    stateCode: "IL",
    expectedTemplates: ["il_1040x"],
    run: async (loadTemplate) => {
      const deps = [
        {
          age: 5,
          qualifyingChildUnder17: true,
          tin: "work_ssn" as const,
          meetsCitizenshipRequirement: true,
          eicDetails: {
            firstName: "Ari",
            lastName: "Example",
            ssn: "000-00-0001",
            birthYear: 2020,
            relationship: "Child",
            monthsInUs: 12,
            qualifyingForEic: true,
            youngerChild: true,
          },
        },
      ];
      const base = stateAmendmentDraft("IL", {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Prairie Co",
            box1WagesCents: 3_000_000,
            box2FedWithheldCents: 250_000,
            state: "IL",
            box16StateWagesCents: 3_000_000,
            box17StateWithheldCents: 150_000,
          },
        ],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: deps },
        earnedIncomeCredit: {
          qualifyingChildrenCount: 1,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
        },
      });
      const original = TaxReturnInputSchema.parse(base);
      const corrected = TaxReturnInputSchema.parse({
        ...base,
        form1099Ints: [{ id: "i1", payer: "Midwest Bank", box1InterestCents: 100_000 }],
      });
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { IL: { paidCents: 15_000, overpaymentCents: 5_000 } },
          reason: "income",
          confirmed: true,
        },
        loadTemplate,
      );
      const sp = mustGet(packet.statePackets.find((p) => p.code === "IL"), "IL state packet");
      if (sp.tier !== "official" || sp.fallback) {
        throw new Error(`IL amendment packet fell back to ${sp.tier}: ${sp.fallbackReason ?? "unknown"}`);
      }
      const before = calculateReturn(original);
      const after = calculateReturn(corrected);
      const reportState = mustGet(packet.report.states.find((s) => s.code === "IL"), "IL amendment report");
      const expected = mapIl1040XFields(corrected, before.state, after.state, after, reportState, packet.report);
      const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const readback = readStateAmendmentReadback(doc.getForm(), "il_1040x.");
      const checked = verifyStateAmendmentMappedReadback("IL-1040-X", expected, readback);
      if (Number(readback.text[IL_1040X_FIELDS.eitc] ?? "0") <= 0 || Number(readback.text[IL_1040X_FIELDS.childTaxCredit] ?? "0") <= 0) {
        throw new Error(
          `IL-1040-X expected positive EITC and CTC, got EITC=${readback.text[IL_1040X_FIELDS.eitc]}, CTC=${readback.text[IL_1040X_FIELDS.childTaxCredit]}`,
        );
      }
      if (readback.text[IL_1040X_FIELDS.residentsTaxCalc] !== readback.text[IL_1040X_FIELDS.incomeTax]) {
        throw new Error(
          `IL-1040-X Line 12 (${readback.text[IL_1040X_FIELDS.residentsTaxCalc]}) !== Line 14 (${readback.text[IL_1040X_FIELDS.incomeTax]})`,
        );
      }
      return checked + 2;
    },
  },
  {
    label: "MD Form 502X three-column amended return ($8,000 interest increase, prior payment and refund)",
    stateCode: "MD",
    expectedTemplates: ["md_502x"],
    run: async (loadTemplate) => {
      const { original, corrected, packet, reportState, netDollars, form } = await dedicatedAmendmentPacket("MD", loadTemplate);
      const before = calculateReturn(original);
      const after = calculateReturn(corrected);
      const expected = mapMd502XFields(corrected, before.state, before, after.state, after, reportState, packet.report);
      const readback = readStateAmendmentReadback(form, "md_502x.");
      const checked = verifyStateAmendmentMappedReadback("MD Form 502X", expected, readback);
      const refund = Number(readback.text[MD_502X_FIELDS.refund] ?? "NaN");
      const due = Number(readback.text[MD_502X_FIELDS.additionalDue] ?? "NaN");
      assertAmendmentNet("MD Form 502X", refund - due, netDollars);
      return checked + 1;
    },
  },
  {
    label: "PA Schedule PA-40 X + PA-40 amended packet ($8,000 interest increase, prior payment and refund)",
    stateCode: "PA",
    expectedTemplates: ["pa_40x"],
    extraStateTemplates: ["pa_40"],
    run: async (loadTemplate) => {
      const { original, corrected, packet, reportState, netDollars, form } = await dedicatedAmendmentPacket("PA", loadTemplate);
      const expected = mapPa40XFields(calculateReturn(original).state, calculateReturn(corrected).state, reportState, packet.report);
      const readback = readStateAmendmentReadback(form, "pa_40x.");
      const checked = verifyStateAmendmentMappedReadback("PA Schedule PA-40 X", expected, readback);
      assertAmendmentNet("PA Schedule PA-40 X", -Number(readback.text[PA_40X_FIELDS.balance] ?? "NaN"), netDollars);
      if (readStateAmendmentReadback(form, "pa_40.").checkboxes[PA_40_AMENDED_CHECKBOX]?.checked !== true) {
        throw new Error("PA-40 Amended Return oval not checked");
      }
      return checked + 2;
    },
  },
  {
    label: "NC Schedule AM + D-400 amended packet ($8,000 interest increase, prior payment and refund)",
    stateCode: "NC",
    expectedTemplates: ["nc_d400_am"],
    extraStateTemplates: ["nc_d400"],
    run: async (loadTemplate) => {
      const { corrected, packet, reportState, netDollars, form, sp, doc } = await dedicatedAmendmentPacket("NC", loadTemplate);
      if (sp.pageCount !== 4 || doc.getPageCount() !== 4) {
        throw new Error(`NC amendment expected 4 pages, got sp=${sp.pageCount}, doc=${doc.getPageCount()}`);
      }
      const after = calculateReturn(corrected);
      const schedule = readStateAmendmentReadback(form, "nc_d400_am.");
      const checked = verifyStateAmendmentMappedReadback("NC Schedule AM", mapNcScheduleAmFields(corrected, packet.report), schedule);
      const d400 = readStateAmendmentReadback(form, "nc_d400.");
      const d400Checked = verifyStateAmendmentMappedReadback(
        "NC D-400 (Amended)",
        mapNcD400AmendedFields(corrected, after.state, after, reportState),
        d400,
      );
      if (d400.checkboxes[NC_D400_AMENDED_FIELDS.amendedCheckbox]?.checked !== true) {
        throw new Error("NC D-400 Amended Return circle not checked");
      }
      const refund = Number(d400.text[NC_D400_FIELDS.refund] ?? "NaN");
      const due = Number(d400.text[NC_D400_FIELDS.amountDue] ?? "NaN");
      assertAmendmentNet("NC D-400 (Amended)", refund - due, netDollars);
      return checked + d400Checked + 2;
    },
  },
];

