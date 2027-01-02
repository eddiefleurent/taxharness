export const GUEST_JSON_SOURCE = `
  const nativeParse = JSON.parse;
  const primitiveJson = JSON.stringify;
  const isRawJson = JSON.isRawJSON;
  const numberValue = Number.prototype.valueOf;
  const stringValue = String.prototype.valueOf;
  const booleanValue = Boolean.prototype.valueOf;
  const bigintValue = BigInt.prototype.valueOf;
  const boxed = (method, value) => {
    try { return apply(method, value, []); } catch { return undefined; }
  };
  const jsonMethods = {
    parse(text, reviver) {
      const source = toString(text);
      if (jsonExceedsDepth(source, maxDepth)) failDepth();
      return nativeParse(source, reviver);
    },
    stringify(value, replacer, space) {
      let keys;
      if (isArray(replacer)) {
        const length = toLength(replacer.length);
        const seen = new SetCtor();
        let last;
        for (let i = 0; i < length; i++) {
          const item = replacer[i];
          let key;
          if (typeof item === "string" || typeof item === "number" ||
              (isObject(item) && (boxed(stringValue, item) !== undefined || boxed(numberValue, item) !== undefined))) {
            key = toString(item);
          }
          if (key === undefined || has(seen, key)) continue;
          add(seen, key);
          const entry = { key, next: null };
          if (last) last.next = entry;
          else keys = entry;
          last = entry;
        }
        if (!keys) keys = null;
      }
      const replace = typeof replacer === "function" ? replacer : undefined;
      if (isObject(space)) {
        if (boxed(numberValue, space) !== undefined) space = +space;
        else if (boxed(stringValue, space) !== undefined) space = toString(space);
      }
      let gap = "";
      if (typeof space === "string") gap = apply(slice, space, [0, 10]);
      if (typeof space === "number") {
        for (let i = 0, count = toInteger(space); i < count && i < 10; i++) gap += " ";
      }
      const active = new SetCtor();
      const root = { "": value };
      let frame = { holder: root, depth: 0, index: 0, indent: "", parent: null };
      let output = "";
      for (;;) {
        let key;
        if (frame.depth === 0) {
          if (frame.index++ === 0) key = "";
        } else if (frame.array || frame.keys) {
          if (frame.index < frame.length) {
            key = frame.array ? toString(frame.index) : frame.keys[frame.index];
            frame.index++;
          }
        } else if (frame.entry) {
          key = frame.entry.key;
          frame.entry = frame.entry.next;
        }
        if (key === undefined) {
          if (!frame.parent) return output;
          if (gap && frame.wrote) output += "\\n" + frame.parent.indent;
          output += frame.array ? "]" : "}";
          remove(active, frame.holder);
          frame = frame.parent;
          continue;
        }
        let item = frame.holder[key];
        if (isObject(item) || typeof item === "bigint") {
          const method = item.toJSON;
          if (typeof method === "function") item = apply(method, item, [key]);
        }
        if (replace) item = apply(replace, frame.holder, [key, item]);
        if (isObject(item)) {
          if (boxed(numberValue, item) !== undefined) item = +item;
          else if (boxed(stringValue, item) !== undefined) item = toString(item);
          else {
            const bool = boxed(booleanValue, item);
            if (bool !== undefined) item = bool;
            else {
              const big = boxed(bigintValue, item);
              if (big !== undefined) item = big;
            }
          }
        }
        const kind = typeof item;
        if (kind === "bigint") throw new TypeErrorCtor("Cannot serialize a BigInt");
        if (kind === "undefined" || kind === "function" || kind === "symbol") {
          if (frame.depth === 0) return undefined;
          if (!frame.array) continue;
          item = null;
        }
        if (frame.depth !== 0) {
          if (frame.wrote) output += ",";
          frame.wrote = true;
          if (gap) output += "\\n" + frame.indent;
          if (!frame.array) output += primitiveJson(key) + (gap ? ": " : ":");
        }
        if (item === null || typeof item !== "object") {
          output += primitiveJson(item);
          continue;
        }
        if (isRawJson && isRawJson(item)) {
          output += item.rawJSON;
          continue;
        }
        if (has(active, item)) throw new TypeErrorCtor("circular reference");
        if (frame.depth >= maxDepth) failDepth();
        add(active, item);
        const array = isArray(item);
        const ownKeys = !array && keys === undefined ? objectKeys(item) : undefined;
        const length = array ? toLength(item.length) : ownKeys ? ownKeys.length : 0;
        output += array ? "[" : "{";
        frame = { holder: item, depth: frame.depth + 1, indent: frame.indent + gap, parent: frame,
          index: 0, array, length, keys: ownKeys, entry: keys, wrote: false };
      }
    },
  };
  replaceMethod(JSON, "parse", jsonMethods.parse);
  replaceMethod(JSON, "stringify", jsonMethods.stringify);
`;
