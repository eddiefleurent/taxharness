import { expectTypeOf, it } from "vitest";
import {
  type ExtractedCapitalLot,
  ExtractedCapitalLotSchema,
  type ExtractedForm1099Div,
  ExtractedForm1099DivSchema,
  type ExtractedW2,
  ExtractedW2Schema,
} from "../../src/ai/extracted.js";

it("keeps parsed records assignable to public extraction types", () => {
  expectTypeOf(ExtractedW2Schema.parse).returns.toExtend<ExtractedW2>();
  expectTypeOf(ExtractedForm1099DivSchema.parse).returns.toEqualTypeOf<ExtractedForm1099Div>();
  expectTypeOf(ExtractedCapitalLotSchema.parse).returns.toEqualTypeOf<ExtractedCapitalLot>();
});
