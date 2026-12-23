export function photoPage(jpeg: Uint8Array<ArrayBuffer>, width: number, height: number): Blob {
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 3200) || jpeg[0] !== 255 || jpeg[1] !== 216)
    throw new Error("Invalid photo");
  const parts: BlobPart[] = [];
  const offsets: number[] = [];
  const encoder = new TextEncoder();
  let length = 0;
  function append(value: string | Uint8Array<ArrayBuffer>) {
    const bytes = typeof value === "string" ? encoder.encode(value) : value;
    parts.push(bytes);
    length += bytes.byteLength;
  }
  function object(body: string, stream?: Uint8Array<ArrayBuffer>) {
    offsets.push(length);
    append(`${offsets.length} 0 obj\n<< ${body}`);
    if (stream) {
      append(` /Length ${stream.length} >>\nstream\n`);
      append(stream);
      append("\nendstream");
    } else append(" >>");
    append("\nendobj\n");
  }
  const scale = 792 / Math.max(width, height);
  const w = (width * scale).toFixed(3);
  const h = (height * scale).toFixed(3);
  append("%PDF-1.4\n");
  object("/Type /Catalog /Pages 2 0 R");
  object("/Type /Pages /Kids [3 0 R] /Count 1");
  object(`/Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Photo 4 0 R >> >> /Contents 5 0 R`);
  object(
    `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
    jpeg,
  );
  object("", encoder.encode(`q ${w} 0 0 ${h} 0 0 cm /Photo Do Q`));
  const xref = length;
  append("xref\n0 6\n0000000000 65535 f \n");
  for (const offset of offsets) append(`${String(offset).padStart(10, "0")} 00000 n \n`);
  append(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

export async function preparePhoto(file: File, canvas: HTMLCanvasElement) {
  if (file.size > 15 * 1024 * 1024) throw new Error("size");
  const image = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, 3200 / Math.max(image.width, image.height));
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  } finally {
    image.close();
  }
  const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.94));
  if (!jpeg) throw new Error("encoding");
  const pdf = photoPage(new Uint8Array(await jpeg.arrayBuffer()), canvas.width, canvas.height);
  if (pdf.size > 15 * 1024 * 1024) throw new Error("size");
  return new File([pdf], `scan-${crypto.randomUUID()}.pdf`, { type: "application/pdf" });
}
