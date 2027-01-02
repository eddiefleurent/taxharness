import { GUEST_BRIDGE_LOG_SOURCE } from "./guest-bridge-log-source.js";

export const MAX_ERROR_CHARS = 500;
export const MAX_ERROR_DETAILS_BYTES = 16 * 1024;

export const GUEST_BRIDGE_SOURCE = `(() => {
  const isArray = Array.isArray;
  const isView = ArrayBuffer.isView;
  const objectKeys = Object.keys;
  const getProto = Object.getPrototypeOf;
  const getOwnPropDesc = Object.getOwnPropertyDescriptor;
  const isFiniteNumber = Number.isFinite;
  const toStr = String;
  const stringifyPrimitive = JSON.stringify;
  const SetCtor = Set;
  const MapCtor = Map;
  const PromiseProto = Promise.prototype;
  const ErrorProto = Error.prototype;
  const RangeErrorCtor = RangeError;
  const RegExpProto = RegExp.prototype;
  const call = Function.prototype.call;
  const setHas = call.bind(Set.prototype.has);
  const setAdd = call.bind(Set.prototype.add);
  const setDelete = call.bind(Set.prototype.delete);
  const depthErrors = new WeakSet();
  const weakSetAdd = call.bind(WeakSet.prototype.add);
  const weakSetHas = call.bind(WeakSet.prototype.has);
  const isDepthError = (error) => weakSetHas(depthErrors, error);
  const charCodeAt = call.bind(String.prototype.charCodeAt);
  const slice = call.bind(String.prototype.slice);
  const dateGetTime = call.bind(Date.prototype.getTime);
  const dateToISOString = call.bind(Date.prototype.toISOString);
  const mapSize = call.bind(getOwnPropDesc(Map.prototype, "size").get);
  const mapEntries = call.bind(Map.prototype.entries);
  const mapIterNext = call.bind(getProto(new MapCtor().entries()).next);
  const setSize = call.bind(getOwnPropDesc(Set.prototype, "size").get);
  const setValues = call.bind(Set.prototype.values);
  const setIterNext = call.bind(getProto(new SetCtor().values()).next);
  const reSource = call.bind(getOwnPropDesc(RegExpProto, "source").get);
  const flagEntries = [
    ["hasIndices", "d"],
    ["global", "g"],
    ["ignoreCase", "i"],
    ["multiline", "m"],
    ["dotAll", "s"],
    ["unicode", "u"],
    ["unicodeSets", "v"],
    ["sticky", "y"],
  ];
  const reFlagGetters = [];
  for (let i = 0; i < flagEntries.length; i++) {
    const desc = getOwnPropDesc(RegExpProto, flagEntries[i][0]);
    if (desc && typeof desc.get === "function") {
      reFlagGetters[reFlagGetters.length] = [call.bind(desc.get), flagEntries[i][1]];
    }
  }
  const hasProto = (val, targetProto) => {
    try {
      let proto = getProto(val);
      for (let i = 0; i < 64 && proto !== null; i++) {
        if (proto === targetProto) return true;
        proto = getProto(proto);
      }
    } catch {
      return false;
    }
    return false;
  };
  const nativeIsError = typeof Error.isError === "function" ? Error.isError : null;
  const isErrorObj = (val) => {
    if (nativeIsError !== null) {
      try {
        return nativeIsError(val);
      } catch {
        return false;
      }
    }
    return hasProto(val, ErrorProto);
  };
  const tryDateTime = (val) => {
    try {
      return dateGetTime(val);
    } catch {
      return undefined;
    }
  };
  const tryMapSize = (val) => {
    try {
      return mapSize(val);
    } catch {
      return undefined;
    }
  };
  const trySetSize = (val) => {
    try {
      return setSize(val);
    } catch {
      return undefined;
    }
  };
  const tryRegExp = (val) => {
    if (val === RegExpProto) return undefined;
    try {
      const source = reSource(val);
      let flags = "";
      for (let i = 0; i < reFlagGetters.length; i++) {
        if (reFlagGetters[i][0](val)) flags += reFlagGetters[i][1];
      }
      return "/" + source + "/" + flags;
    } catch {
      return undefined;
    }
  };
  const readErrorString = (obj, key, fallback, maxChars) => {
    try {
      const raw = obj[key];
      return typeof raw === "string" ? slice(raw, 0, maxChars) : fallback;
    } catch {
      return fallback;
    }
  };
  const readErrorDetails = (obj) => {
    try {
      const raw = obj.details;
      return raw !== null && typeof raw === "object" ? raw : undefined;
    } catch {
      return undefined;
    }
  };
  const LIMIT = {};
  const CYCLE = {};
  const DEPTH = {};
  const INVALID = {};
  const PROMISE = {};

  const utf8Bytes = (str) => {
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
      const code = charCodeAt(str, i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = charCodeAt(str, i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
        } else bytes += 3;
      } else bytes += 3;
    }
    return bytes;
  };

  const serializeJson = (value, maxBytes, maxDepth) => {
    if (value === undefined) return "0null";
    let remaining = maxBytes;
    let out = "";
    const active = new SetCtor();
    const emitAscii = (token) => {
      remaining -= token.length;
      if (remaining < 0) throw LIMIT;
      out += token;
    };
    const emitString = (str) => {
      if (str.length + 2 > remaining) throw LIMIT;
      const escaped = stringifyPrimitive(str);
      remaining -= utf8Bytes(escaped);
      if (remaining < 0) throw LIMIT;
      out += escaped;
    };
    const emitProp = (key, prop, depth, first) => {
      const propKind = typeof prop;
      if (propKind === "undefined" || propKind === "function" || propKind === "symbol") return first;
      if (!first) emitAscii(",");
      emitString(key);
      emitAscii(":");
      visit(prop, depth + 1, false);
      return false;
    };
    const visit = (val, depth, inArray) => {
      if (val === null) { emitAscii("null"); return; }
      const kind = typeof val;
      if (kind === "boolean") { emitAscii(val ? "true" : "false"); return; }
      if (kind === "number") { emitAscii(isFiniteNumber(val) ? toStr(val) : "null"); return; }
      if (kind === "string") { emitString(val); return; }
      if (kind === "bigint") throw INVALID;
      if (kind === "undefined" || kind === "function" || kind === "symbol") {
        if (inArray) { emitAscii("null"); return; }
        throw INVALID;
      }
      if (hasProto(val, PromiseProto)) throw PROMISE;
      if (setHas(active, val)) throw CYCLE;
      if (depth >= maxDepth) throw DEPTH;
      setAdd(active, val);
      try {
        if (isArray(val)) {
          const len = val.length;
          if (len > 0 && len * 2 + 1 > remaining) throw LIMIT;
          emitAscii("[");
          for (let i = 0; i < len; i++) {
            if (i > 0) emitAscii(",");
            visit(val[i], depth + 1, true);
          }
          emitAscii("]");
          return;
        }
        const dateTs = tryDateTime(val);
        if (dateTs !== undefined) {
          if (isFiniteNumber(dateTs)) emitString(dateToISOString(val));
          else emitAscii("null");
          return;
        }
        const reText = tryRegExp(val);
        if (reText !== undefined) {
          emitString(reText);
          return;
        }
        const mSize = tryMapSize(val);
        if (mSize !== undefined) {
          if (mSize > 0 && mSize * 5 + 1 > remaining) throw LIMIT;
          emitAscii("[");
          const iter = mapEntries(val);
          let first = true;
          for (let step = mapIterNext(iter); !step.done; step = mapIterNext(iter)) {
            if (!first) emitAscii(",");
            first = false;
            const pair = step.value;
            emitAscii("[");
            visit(pair[0], depth + 1, true);
            emitAscii(",");
            visit(pair[1], depth + 1, true);
            emitAscii("]");
          }
          emitAscii("]");
          return;
        }
        const sSize = trySetSize(val);
        if (sSize !== undefined) {
          if (sSize > 0 && sSize * 2 + 1 > remaining) throw LIMIT;
          emitAscii("[");
          const iter = setValues(val);
          let first = true;
          for (let step = setIterNext(iter); !step.done; step = setIterNext(iter)) {
            if (!first) emitAscii(",");
            first = false;
            visit(step.value, depth + 1, true);
          }
          emitAscii("]");
          return;
        }
        if (isErrorObj(val)) {
          emitAscii('{"name":');
          emitString(readErrorString(val, "name", "Error", ${MAX_ERROR_CHARS}));
          emitAscii(',"message":');
          emitString(readErrorString(val, "message", "", ${MAX_ERROR_CHARS}));
          const rawDetails = readErrorDetails(val);
          if (rawDetails !== undefined) {
            emitAscii(',"details":');
            visit(rawDetails, depth + 1, false);
          }
          const errorKeys = objectKeys(val);
          for (let i = 0; i < errorKeys.length; i++) {
            const key = errorKeys[i];
            if (key === "name" || key === "message" || key === "stack") continue;
            if (key === "details" && rawDetails !== undefined) continue;
            let prop;
            try {
              prop = val[key];
            } catch {
              continue;
            }
            emitProp(key, prop, depth, false);
          }
          emitAscii("}");
          return;
        }
        if (isView(val) && val.byteLength > remaining) throw LIMIT;
        emitAscii("{");
        const keys = objectKeys(val);
        let first = true;
        for (let i = 0; i < keys.length; i++) {
          first = emitProp(keys[i], val[keys[i]], depth, first);
        }
        emitAscii("}");
      } finally {
        setDelete(active, val);
      }
    };
    try {
      visit(value, 0, false);
      return "0" + out;
    } catch (err) {
      if (err === LIMIT) return "1";
      if (err === CYCLE) return "2";
      if (err === DEPTH) return "3";
      if (err === PROMISE) return "5";
      if (isDepthError(err)) return "6";
      return "4";
    }
  };
${GUEST_BRIDGE_LOG_SOURCE}
  const extractError = (value, maxChars, maxDetailsBytes, maxDetailsDepth) => {
    if (typeof value === "string") return '["Error",' + stringifyPrimitive(slice(value, 0, maxChars)) + "]";
    if (value !== null && typeof value === "object") {
      let detailsJson = "";
      try {
        const rawDetails = readErrorDetails(value);
        if (rawDetails !== undefined) {
          const serialized = serializeJson(rawDetails, maxDetailsBytes, maxDetailsDepth);
          if (charCodeAt(serialized, 0) === 48) detailsJson = "," + slice(serialized, 1);
        }
      } catch {
        detailsJson = "";
      }
      return (
        "[" +
        stringifyPrimitive(readErrorString(value, "name", "Error", maxChars)) +
        "," +
        stringifyPrimitive(readErrorString(value, "message", "", maxChars)) +
        detailsJson +
        "]"
      );
    }
    return '["Error",""]';
  };

  const makeStackError = () => {
    const error = new RangeErrorCtor("Maximum call stack size exceeded");
    weakSetAdd(depthErrors, error);
    return error;
  };
  return { serializeJson, formatLog, extractError, makeStackError };
})();`;
