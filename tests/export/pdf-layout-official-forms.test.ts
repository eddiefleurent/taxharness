import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect } from "vitest";
import { OFFICIAL_IRS_FORM_TEMPLATE_KEYS, PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS } from "../../src/export/acroform-manifest.js";
import { reconstructLayoutPage } from "../../src/parsers/pdf-layout-grid.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { reconstructLayoutPage as reconstructBefore1040Fix } from "../helpers/pdf-layout-before-1040-fix.js";
import { pdfPages } from "../helpers/pdf-pages.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const FORM_COUNT = 63;
const HASH_CHARS = 16;
const EXPECTED_FORM_FILES = new Set(
  [...OFFICIAL_IRS_FORM_TEMPLATE_KEYS, ...PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS].map((key) => `${key}.pdf`),
);

function pageHash(text: string | null): string | null {
  return text === null ? null : createHash("sha256").update(text).digest("hex").slice(0, HASH_CHARS);
}

describe("official 2025 IRS form layout", () => {
  test("matches the pre-1040-fix parser on every page of every bundled form", async () => {
    const files = readdirSync(FORMS_DIR)
      .filter((name) => name.endsWith(".pdf") && EXPECTED_FORM_FILES.has(name))
      .sort();
    expect(files).toHaveLength(FORM_COUNT);

    const snapshot = [];
    for (const file of files) {
      const pages = await pdfPages(resolve(FORMS_DIR, file));
      const strict = pages.map((page) => reconstructLayoutPage(page, { mode: "strict" }));
      const before = pages.map((page) => reconstructBefore1040Fix(page));
      expect(strict, file).toEqual(before);
      const dropRotated = pages.map((page) => reconstructLayoutPage(page, { mode: "drop-rotated" }));
      expect(dropRotated, file).toHaveLength(pages.length);
      snapshot.push({
        form: file.replace(/\.pdf$/u, ""),
        pages: pages.length,
        strict: strict.map(pageHash),
        dropRotated: dropRotated.map(pageHash),
      });
    }

    expect(snapshot).toEqual([
      { form: "f1040", pages: 2, strict: [null, "ae2a507f9bdf4a91"], dropRotated: ["e405f2d294987f9d", "ae2a507f9bdf4a91"] },
      {
        form: "f1040es",
        pages: 16,
        strict: [
          null,
          "041f498ce07079f5",
          "87089f049d89edc0",
          "47f28790769b3fb9",
          "e7749ef51a695742",
          "ed21c92c905d9e10",
          "8b2d5bd1ff71eae3",
          "6759c9f89a92bf21",
          "6f2e825a8b2632f2",
          "9605cbfe22a0c1a7",
          "5ef464114c37e3a2",
          null,
          null,
          null,
          null,
          "2b8a08bec91cd04d",
        ],
        dropRotated: [
          null,
          "041f498ce07079f5",
          "87089f049d89edc0",
          "47f28790769b3fb9",
          "e7749ef51a695742",
          "ed21c92c905d9e10",
          "8b2d5bd1ff71eae3",
          "6759c9f89a92bf21",
          "6f2e825a8b2632f2",
          "9605cbfe22a0c1a7",
          "5ef464114c37e3a2",
          null,
          "c156d0db6a1aadb8",
          "19cfac89027331d2",
          "531271a5c1c00bd6",
          "2b8a08bec91cd04d",
        ],
      },
      { form: "f1040s1", pages: 2, strict: [null, "1bc2deb948e293da"], dropRotated: ["676ee1b49067c88e", "1bc2deb948e293da"] },
      { form: "f1040s1a", pages: 2, strict: [null, "ba439d063fa46bdd"], dropRotated: ["f9544329d24c4a1b", "ba439d063fa46bdd"] },
      { form: "f1040s2", pages: 2, strict: [null, "e6302ca7e7a5bea3"], dropRotated: ["638519093873094e", "e6302ca7e7a5bea3"] },
      { form: "f1040s3", pages: 1, strict: [null], dropRotated: ["e959c35859f67e59"] },
      { form: "f1040s8", pages: 2, strict: [null, "829e7785698c805a"], dropRotated: ["0f37555a8dabc70f", "829e7785698c805a"] },
      { form: "f1040sa", pages: 1, strict: [null], dropRotated: ["0dacedd539dd5844"] },
      { form: "f1040sb", pages: 1, strict: [null], dropRotated: ["0f42a01c473fc491"] },
      { form: "f1040sc", pages: 2, strict: [null, "d5cb0473e07ff9d0"], dropRotated: ["0a5752569eee4eea", "d5cb0473e07ff9d0"] },
      { form: "f1040sd", pages: 2, strict: [null, "999c93691a2ee5e7"], dropRotated: ["c3f3a6c559a679a2", "999c93691a2ee5e7"] },
      { form: "f1040se", pages: 2, strict: [null, "551a56bc9785cb86"], dropRotated: ["47cb87627281b1a3", "551a56bc9785cb86"] },
      { form: "f1040sei", pages: 2, strict: [null, null], dropRotated: ["b3637ff32a00f73e", null] },
      { form: "f1040sf", pages: 2, strict: [null, null], dropRotated: ["0d0c8922bcd9209b", null] },
      { form: "f1040sh", pages: 2, strict: [null, "a17823cb629cd59f"], dropRotated: ["aa63cff0f4d352a5", "a17823cb629cd59f"] },
      { form: "f1040sj", pages: 2, strict: [null, "1b3b73a63860a6f1"], dropRotated: ["7134ca012eb07531", "1b3b73a63860a6f1"] },
      { form: "f1040sr", pages: 2, strict: [null, "09c7d2d4db43e715"], dropRotated: ["1ebd26f6faddbe4e", "09c7d2d4db43e715"] },
      { form: "f1040sse", pages: 2, strict: [null, "56c3653efcb3dbcc"], dropRotated: ["306e8cfd581270bc", "56c3653efcb3dbcc"] },
      { form: "f1040v", pages: 2, strict: [null, "e2cbf42a7d6d2b44"], dropRotated: ["5f7999fab7fdc8eb", "e2cbf42a7d6d2b44"] },
      { form: "f1116", pages: 2, strict: [null, "58764a49fd02f9e1"], dropRotated: ["e426d2ea9fb6541a", "58764a49fd02f9e1"] },
      { form: "f2106", pages: 2, strict: [null, "a0c3ba238577beeb"], dropRotated: ["e4ef3aacba10a571", "a0c3ba238577beeb"] },
      {
        form: "f2210",
        pages: 3,
        strict: [null, "8b190493d435d599", "a54a93bd37d01121"],
        dropRotated: ["0bd0b1b2d1305abe", "8b190493d435d599", "a54a93bd37d01121"],
      },
      { form: "f2441", pages: 2, strict: [null, "09554d4120a8b9b9"], dropRotated: ["07d16c75aee2477d", "09554d4120a8b9b9"] },
      {
        form: "f2555",
        pages: 3,
        strict: [null, "77b102f53f2b4b88", "21b5a80a6a0a4630"],
        dropRotated: ["6e6a3d7e3477917c", "77b102f53f2b4b88", "21b5a80a6a0a4630"],
      },
      { form: "f3903", pages: 1, strict: [null], dropRotated: ["36600151dc752afc"] },
      { form: "f4137", pages: 2, strict: [null, "8f375a187ea1d914"], dropRotated: [null, "8f375a187ea1d914"] },
      {
        form: "f4562",
        pages: 3,
        strict: [null, "287a131ec9d03b7a", "528689fc7b71af99"],
        dropRotated: ["469565631960ab13", "287a131ec9d03b7a", "528689fc7b71af99"],
      },
      { form: "f461", pages: 1, strict: [null], dropRotated: ["a3539872430937a8"] },
      {
        form: "f4684",
        pages: 4,
        strict: [null, "ce8cd7de6ccf1a6a", "9b327c2c4d17cf34", "1c78694fe50106e8"],
        dropRotated: ["34f638287cff6614", "ce8cd7de6ccf1a6a", "9b327c2c4d17cf34", "1c78694fe50106e8"],
      },
      { form: "f4797", pages: 2, strict: [null, "860e7b7e2f457811"], dropRotated: ["832aeebb8fd6212f", "860e7b7e2f457811"] },
      {
        form: "f4868",
        pages: 4,
        strict: [null, "eac3baf163023676", null, "a2d7173453ef63a9"],
        dropRotated: [null, "eac3baf163023676", null, "a2d7173453ef63a9"],
      },
      {
        form: "f4952",
        pages: 4,
        strict: [null, "540ed2c5f970f2d4", null, null],
        dropRotated: ["cd56bfc8bffc8d33", "540ed2c5f970f2d4", null, null],
      },
      {
        form: "f5329",
        pages: 3,
        strict: [null, "6818511fd5c6dc27", "7276cb15fcdb1020"],
        dropRotated: ["b179d235fe53115a", "6818511fd5c6dc27", "7276cb15fcdb1020"],
      },
      {
        form: "f5695",
        pages: 4,
        strict: [null, "3a7a692eca767eef", "db7c2e6f96c93120", "89ad5a05b0bd2cb8"],
        dropRotated: ["186ddca859a2f323", "3a7a692eca767eef", "db7c2e6f96c93120", "89ad5a05b0bd2cb8"],
      },
      { form: "f6251", pages: 2, strict: [null, "4a05832d5295605e"], dropRotated: ["3c8753c19a3d0bd9", "4a05832d5295605e"] },
      {
        form: "f6252",
        pages: 4,
        strict: [null, "195517c2296b8d7e", "d122687be0cfa9f6", "a2345514b9333094"],
        dropRotated: ["47e5763378e6afe8", "195517c2296b8d7e", "d122687be0cfa9f6", "a2345514b9333094"],
      },
      {
        form: "f6781",
        pages: 4,
        strict: [null, "725814be94bc068b", null, "e4756b3a4577d7cb"],
        dropRotated: ["0262cf4b47660325", "725814be94bc068b", null, "e4756b3a4577d7cb"],
      },
      { form: "f7206", pages: 1, strict: [null], dropRotated: ["ff160f6faf1f7df0"] },
      { form: "f8283", pages: 2, strict: ["e272731ea3069dc5", "b74ac9bcc12ec4f0"], dropRotated: ["e272731ea3069dc5", "b74ac9bcc12ec4f0"] },
      { form: "f8396", pages: 2, strict: [null, null], dropRotated: ["c61018eb97a58afa", null] },
      {
        form: "f8582",
        pages: 3,
        strict: [null, "671f9ab85e94d679", "0a1fad1946dfaf9e"],
        dropRotated: ["5bbbd90ededa04b3", "671f9ab85e94d679", "0a1fad1946dfaf9e"],
      },
      { form: "f8606", pages: 2, strict: [null, "9c4c78b1612418ae"], dropRotated: ["651bd287363362ef", "9c4c78b1612418ae"] },
      { form: "f8615", pages: 1, strict: [null], dropRotated: ["60e675e12baa9523"] },
      {
        form: "f8801",
        pages: 4,
        strict: [null, "54b642adc01646bd", "46d82acff4dd1df7", "040178e4a1493d67"],
        dropRotated: ["819078d32aa1fce4", "54b642adc01646bd", "46d82acff4dd1df7", "040178e4a1493d67"],
      },
      {
        form: "f8815",
        pages: 4,
        strict: [null, "f113e9cef4d498e4", "27cca496ae56aa7e", "f0b85a5994f7395f"],
        dropRotated: ["aa45080b4d4a2b1b", "f113e9cef4d498e4", "27cca496ae56aa7e", "f0b85a5994f7395f"],
      },
      { form: "f8824", pages: 2, strict: [null, "a119ce9aaec92900"], dropRotated: ["ad628340c80a73b0", "a119ce9aaec92900"] },
      { form: "f8829", pages: 1, strict: [null], dropRotated: ["23cc86f873a27996"] },
      { form: "f8839", pages: 2, strict: [null, "6bbb7a60b069ef4d"], dropRotated: ["eca1ae695fd083ec", "6bbb7a60b069ef4d"] },
      { form: "f8853", pages: 2, strict: [null, "a01a5fd99308fffc"], dropRotated: ["8d5a12ed53f4bdcc", "a01a5fd99308fffc"] },
      { form: "f8863", pages: 2, strict: [null, "15a638576cf9043c"], dropRotated: ["f5ca3ef45a2aeeb4", "15a638576cf9043c"] },
      { form: "f8880", pages: 2, strict: [null, "244c0870d2b8b0b6"], dropRotated: ["bfd524e9e25e8fe3", "244c0870d2b8b0b6"] },
      { form: "f8889", pages: 1, strict: [null], dropRotated: ["1705de6840b650e7"] },
      {
        form: "f8915f",
        pages: 4,
        strict: [null, "006657770c6e3f66", "d3d1070411338360", "5ead4954163bbafb"],
        dropRotated: ["a2cf3fbc7e71eedf", "006657770c6e3f66", "d3d1070411338360", "5ead4954163bbafb"],
      },
      { form: "f8919", pages: 2, strict: [null, null], dropRotated: ["1bd9869f9f2508c7", null] },
      { form: "f8949", pages: 2, strict: [null, "7823f5601f57a0cf"], dropRotated: ["c99add8b96a38563", "7823f5601f57a0cf"] },
      {
        form: "f8958",
        pages: 4,
        strict: ["097bbdbe0630309d", "3c4685da53b3a391", "1c3f6630a2a7cf13", "502e0b1115528ccc"],
        dropRotated: ["097bbdbe0630309d", "3c4685da53b3a391", "1c3f6630a2a7cf13", "502e0b1115528ccc"],
      },
      { form: "f8959", pages: 1, strict: [null], dropRotated: ["767cfb14f4ef6482"] },
      { form: "f8960", pages: 1, strict: [null], dropRotated: ["fa7ce6e54a42f4b7"] },
      { form: "f8962", pages: 2, strict: [null, "7baa8ccd375025d2"], dropRotated: ["56c405ce33c0fb3b", "7baa8ccd375025d2"] },
      { form: "f8995", pages: 1, strict: [null], dropRotated: ["5205750169dcf801"] },
      { form: "f8995a", pages: 2, strict: [null, "ac4404b273d877b9"], dropRotated: ["7956812e0050eb6d", "ac4404b273d877b9"] },
      {
        form: "f8997",
        pages: 4,
        strict: [null, "f58658cbcb32b4eb", "4e6729799accc1b2", "817729921b483db1"],
        dropRotated: ["eb69c54fe2dfdbe1", "f58658cbcb32b4eb", "4e6729799accc1b2", "817729921b483db1"],
      },
      { form: "f982", pages: 1, strict: ["f593ce426db46782"], dropRotated: ["f593ce426db46782"] },
    ]);
  }, 60_000);
});
