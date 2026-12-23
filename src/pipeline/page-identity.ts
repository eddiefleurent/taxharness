const COPY_BANNER_LINE =
  /^copy [abcd12](?:$|(?:\s*[-\u2013\u2014:,(]\s*|\s+)(?:to be filed\b|for (?:employee(?:'|\u2019)?s?|recipient(?:'|\u2019)?s?|payer(?:'|\u2019)?s?|employer(?:'|\u2019)?s?|state|city|local|federal|social security|internal revenue|irs|records?)\b))/i;
const BANNER_DATA_GUARD = /\baccount\b|<[A-Z][A-Z0-9_]*_[a-f0-9]{8}>|\$\d|\b\d[\d,]*\.\d{2}\b/i;

function isCopyBannerLine(line: string): boolean {
  const plain = line.replace(/^[#*_\s]+|[*_\s]+$/g, "");
  return COPY_BANNER_LINE.test(plain) && !BANNER_DATA_GUARD.test(plain);
}

export function pageIdentityText(text: string): string {
  return text
    .split(/\r\n?|\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line && !isCopyBannerLine(line))
    .join("\n");
}

export async function pageIdentity(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(pageIdentityText(text));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
