import { integerDollars } from "./corrections.js";

const NAME = "[A-Za-z_][A-Za-z0-9_.:-]*";

function decodeXml(text: string): string {
  return text.replace(/&(#x[\da-fA-F]+|#\d+|amp|lt|gt|apos|quot);/g, (_, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number(entity.slice(1)));
    return { amp: "&", lt: "<", gt: ">", apos: "'", quot: '"' }[entity] ?? "";
  });
}

export function extractXmlDollars(xml: string, xpaths: Iterable<string>): Map<string, number> {
  const requested = new Set(xpaths);
  const values = new Map<string, number>();
  const seen = new Set<string>();
  const stack: { name: string; path: string; text: string; child: boolean }[] = [];
  const token = new RegExp(
    `<!--[\\s\\S]*?-->|<\\?[\\s\\S]*?\\?>|<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|</(${NAME})\\s*>|<(${NAME})((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+`,
    "y",
  );
  const attribute = new RegExp(`\\s+(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "y");

  function record(path: string, value: string): void {
    if (!requested.has(path)) return;
    if (seen.has(path)) throw new Error(`Ambiguous benchmark XPath ${path}`);
    seen.add(path);
    if (value.trim()) values.set(path, integerDollars(value));
  }

  let rootSeen = false;
  for (let position = 0; position < xml.length; ) {
    token.lastIndex = position;
    const match = token.exec(xml);
    if (!match) throw new Error(`Malformed or unsupported XML at offset ${position}`);
    position = token.lastIndex;
    const [raw, cdata, close, open, rawAttributes = ""] = match;
    const parent = stack.at(-1);
    if (raw.startsWith("<!--") || raw.startsWith("<?")) continue;
    if (close) {
      if (!parent || parent.name !== close) throw new Error("Mismatched XML closing tag");
      if (parent.child && requested.has(parent.path)) throw new Error(`Expected a scalar at ${parent.path}`);
      record(parent.path, parent.text);
      stack.pop();
    } else if (open) {
      if (!parent && rootSeen) throw new Error("Multiple XML roots");
      rootSeen = true;
      if (parent) parent.child = true;
      const path = `${parent?.path ?? ""}/${open}`;
      const selfClosing = rawAttributes.endsWith("/");
      const attributes = selfClosing ? rawAttributes.slice(0, -1) : rawAttributes;
      const names = new Set<string>();
      attribute.lastIndex = 0;
      for (let end = 0; attributes.slice(end).trim(); end = attribute.lastIndex) {
        const entry = attribute.exec(attributes);
        const name = entry?.[1];
        if (!name || names.has(name)) throw new Error("Malformed XML attributes");
        names.add(name);
        const xpath = `${path}/@${name}`;
        if (requested.has(xpath)) record(xpath, decodeXml(entry[2] ?? entry[3] ?? ""));
      }
      if (selfClosing) record(path, "");
      else stack.push({ name: open, path, text: "", child: false });
    } else if (parent) {
      if (requested.has(parent.path)) parent.text += cdata ?? decodeXml(raw);
    } else if (raw.trim()) {
      throw new Error("Unexpected text outside XML root");
    }
  }
  if (!rootSeen || stack.length) throw new Error("Incomplete XML document");
  return values;
}
