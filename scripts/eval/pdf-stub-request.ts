import { z } from "zod";

const part = z.object({
  type: z.string().optional(),
  file: z.object({ file_data: z.string().optional() }).optional(),
  image_url: z.object({ url: z.string().optional() }).optional(),
});
export const stubRequest = z
  .object({
    provider: z.object({ zdr: z.boolean().optional() }).optional(),
    plugins: z.array(z.object({ pdf: z.object({ engine: z.string().optional() }).optional() })).optional(),
    messages: z.array(z.object({ content: z.union([z.string(), z.array(part)]) })),
  })
  .transform((body) => ({
    ...body,
    messages: body.messages.map(({ content }) => ({ content: typeof content === "string" ? [] : content })),
  }));
