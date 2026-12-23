import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TestContext } from "vitest";
import type { OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { FORM_8949_ROWS_PER_PAGE, type Form8949SheetPair, form8949RowFields } from "../../src/export/federal/f8949-fields.js";

const REQUIRED_TEMPLATES = ["f1040.pdf", "f1040s1.pdf", "f1040sd.pdf", "f4797.pdf", "f8949.pdf", "f8997.pdf"] as const;

export function loadTemplates(ctx: TestContext): OfficialIrsTemplates | undefined {
  const dir = resolve(process.cwd(), "assets/forms/2025");
  if (!REQUIRED_TEMPLATES.every((name) => existsSync(resolve(dir, name)))) {
    if (process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1") {
      throw new Error("Missing assets/forms/2025/*.pdf; run make fetch-forms");
    }
    ctx.skip("Missing assets/forms/2025/*.pdf; run make fetch-forms");
    return undefined;
  }
  return {
    f1040: readFileSync(resolve(dir, "f1040.pdf")),
    f1040s1: readFileSync(resolve(dir, "f1040s1.pdf")),
    f1040sd: readFileSync(resolve(dir, "f1040sd.pdf")),
    f4797: readFileSync(resolve(dir, "f4797.pdf")),
    f8949: readFileSync(resolve(dir, "f8949.pdf")),
    f8997: readFileSync(resolve(dir, "f8997.pdf")),
  };
}

export function parseDollars(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 0;
  const trimmed = raw.trim();
  const parenthesized = trimmed.startsWith("(") && trimmed.endsWith(")");
  const body = (parenthesized ? trimmed.slice(1, -1) : trimmed).replace(/[$,\s]/g, "");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(body);
  if (!match) throw new Error(`Unparseable dollar amount: ${raw}`);
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return parenthesized || match[1] === "-" ? -cents : cents;
}

interface PrintedRow {
  description: string;
  dateAcquired: string | undefined;
  dateSold: string | undefined;
  code: string;
  proceeds: number;
  basis: number;
  adjustment: number;
  gainLoss: number;
}

export function printedForm8949Rows(sheets: readonly Form8949SheetPair[]): PrintedRow[] {
  const rows: PrintedRow[] = [];
  for (const sheet of sheets) {
    for (const part of [1, 2] as const) {
      const section = part === 1 ? sheet.part1 : sheet.part2;
      if (section === undefined) continue;
      for (let index = 0; index < FORM_8949_ROWS_PER_PAGE; index++) {
        const fields = form8949RowFields(part, index);
        const description = section.fields.text[fields.description];
        if (description === undefined) continue;
        rows.push({
          description,
          dateAcquired: section.fields.text[fields.dateAcquired],
          dateSold: section.fields.text[fields.dateSold],
          code: section.fields.text[fields.code] ?? "",
          proceeds: parseDollars(section.fields.text[fields.proceeds]),
          basis: parseDollars(section.fields.text[fields.basis]),
          adjustment: parseDollars(section.fields.text[fields.adjustment]),
          gainLoss: parseDollars(section.fields.text[fields.gainLoss]),
        });
      }
    }
  }
  return rows;
}

export function capitalDetailCodes(txf: string): number[] {
  return [...txf.matchAll(/\r\nTD\r\nN(\d+)\r\n/g)].map((match) => Number(match[1]));
}

export function expectedTxfCode(term: "short" | "long", covered: boolean, reportedOn1099B?: boolean): number {
  const long = term === "long";
  if (reportedOn1099B === false) return long ? 714 : 712;
  if (covered) return long ? 323 : 321;
  return long ? 713 : 711;
}
