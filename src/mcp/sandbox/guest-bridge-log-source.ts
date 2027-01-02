const MAX_LOG_DEPTH = 32;

export const GUEST_BRIDGE_LOG_SOURCE = `
  const formatLog = (maxChars, ...args) => {
    if (maxChars <= 0) return "0";
    let remaining = maxChars;
    let out = "";
    const active = new SetCtor();
    const append = (text) => {
      if (remaining <= 0 || text.length === 0) return;
      if (text.length >= remaining) {
        out += slice(text, 0, remaining);
        remaining = 0;
        return;
      }
      out += text;
      remaining -= text.length;
    };
    const appendJsonString = (str) => {
      const bounded = str.length > remaining ? slice(str, 0, remaining) : str;
      append(stringifyPrimitive(bounded));
    };
    const visit = (val, depth, inArray) => {
      if (remaining <= 0) return;
      if (val === null) { append("null"); return; }
      const kind = typeof val;
      if (kind === "boolean") { append(val ? "true" : "false"); return; }
      if (kind === "number") {
        append(isFiniteNumber(val) ? toStr(val) : val !== val ? "NaN" : val > 0 ? "Infinity" : "-Infinity");
        return;
      }
      if (kind === "string") { appendJsonString(val); return; }
      if (kind === "bigint") { append(slice(toStr(val), 0, remaining)); return; }
      if (kind === "undefined" || kind === "function" || kind === "symbol") {
        append(inArray ? "null" : kind === "undefined" ? "undefined" : kind === "symbol" ? "Symbol()" : "[Function]");
        return;
      }
      if (hasProto(val, PromiseProto)) { append("[Promise]"); return; }
      if (setHas(active, val)) { append('"[Circular]"'); return; }
      if (depth >= ${MAX_LOG_DEPTH}) { append('"[MaxDepth]"'); return; }
      setAdd(active, val);
      try {
        if (isArray(val)) {
          append("[");
          const len = val.length;
          for (let i = 0; i < len && remaining > 0; i++) {
            if (i > 0) append(",");
            visit(val[i], depth + 1, true);
          }
          append("]");
          return;
        }
        const dateTs = tryDateTime(val);
        if (dateTs !== undefined) {
          append(isFiniteNumber(dateTs) ? dateToISOString(val) : "Invalid Date");
          return;
        }
        const reText = tryRegExp(val);
        if (reText !== undefined) {
          append(reText);
          return;
        }
        const mSize = tryMapSize(val);
        if (mSize !== undefined) {
          append("Map(" + toStr(mSize) + ") {");
          const iter = mapEntries(val);
          let first = true;
          for (let step = mapIterNext(iter); !step.done && remaining > 0; step = mapIterNext(iter)) {
            if (!first) append(", ");
            first = false;
            const pair = step.value;
            visit(pair[0], depth + 1, false);
            append(" => ");
            visit(pair[1], depth + 1, false);
          }
          append("}");
          return;
        }
        const sSize = trySetSize(val);
        if (sSize !== undefined) {
          append("Set(" + toStr(sSize) + ") {");
          const iter = setValues(val);
          let first = true;
          for (let step = setIterNext(iter); !step.done && remaining > 0; step = setIterNext(iter)) {
            if (!first) append(", ");
            first = false;
            visit(step.value, depth + 1, false);
          }
          append("}");
          return;
        }
        if (isErrorObj(val)) {
          const name = readErrorString(val, "name", "Error", remaining);
          const message = readErrorString(val, "message", "", remaining);
          append(message.length > 0 ? name + ": " + message : name);
          const rawDetails = readErrorDetails(val);
          if (rawDetails !== undefined && remaining > 0) {
            append(" ");
            visit(rawDetails, depth + 1, false);
          }
          return;
        }
        append("{");
        if (isView(val) && val.byteLength > remaining) {
          append('"[TypedArray]"');
        } else {
          const keys = objectKeys(val);
          let first = true;
          for (let i = 0; i < keys.length && remaining > 0; i++) {
            const key = keys[i];
            const prop = val[key];
            const propKind = typeof prop;
            if (propKind === "undefined" || propKind === "function" || propKind === "symbol") continue;
            if (!first) append(",");
            first = false;
            appendJsonString(key);
            append(":");
            visit(prop, depth + 1, false);
          }
        }
        append("}");
      } catch (error) {
        if (isDepthError(error)) throw error;
        append('"[Unserializable]"');
      } finally {
        setDelete(active, val);
      }
    };
    try {
      for (let i = 0; i < args.length && remaining > 0; i++) {
        if (i > 0) append(" ");
        const arg = args[i];
        if (typeof arg === "string") append(arg);
        else visit(arg, 0, false);
      }
    } catch (error) {
      if (isDepthError(error)) return "6";
      throw error;
    }
    return "0" + out;
  };
`;
