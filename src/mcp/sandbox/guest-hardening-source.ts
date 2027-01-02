import { GUEST_ARRAY_SOURCE } from "./guest-array-source.js";
import { GUEST_JSON_SOURCE } from "./guest-json-source.js";
import { jsonExceedsDepth } from "./json-depth-guard.js";
import { MAX_NATIVE_DEPTH, runSourceDepthScan } from "./source-depth-guard.js";
import { classifyOperator, scanRegexCandidate } from "./source-depth-tokens.js";

export const GUEST_HARDENING_SOURCE = `((makeStackError) => {
  const maxDepth = ${MAX_NATIVE_DEPTH};
  const jsonExceedsDepth = (${jsonExceedsDepth});
  const scanRegexCandidate = (${scanRegexCandidate});
  const classifyOperator = (${classifyOperator});
  const runSourceDepthScan = (${runSourceDepthScan});
  const sourceExceedsDepth = (source, limit) => runSourceDepthScan(source, limit, scanRegexCandidate, classifyOperator);
  const TypeErrorCtor = TypeError;
  const ObjectCtor = Object;
  const SetCtor = Set;
  const define = Object.defineProperty;
  const setPrototypeOf = Object.setPrototypeOf;
  const objectKeys = Object.keys;
  const apply = Reflect.apply;
  const construct = Reflect.construct;
  const slice = String.prototype.slice;
  const isArray = Array.isArray;
  const isObject = (value) => value !== null && (typeof value === "object" || typeof value === "function");
  const has = Function.prototype.call.bind(Set.prototype.has);
  const add = Function.prototype.call.bind(Set.prototype.add);
  const remove = Function.prototype.call.bind(Set.prototype.delete);
  const truncate = Math.trunc;
  const min = Math.min;
  const toString = (value) => \`\${value}\`;
  const toInteger = (value) => {
    const n = +value;
    return n === n ? truncate(n) : 0;
  };
  const toLength = (value) => {
    const n = toInteger(value);
    return n <= 0 ? 0 : min(n, 9007199254740991);
  };
  const failDepth = () => { throw makeStackError(); };
  const replaceMethod = (target, key, value) => define(target, key, { __proto__: null, value });
  ${GUEST_JSON_SOURCE}
  ${GUEST_ARRAY_SOURCE}
  const guardSource = (code) => { if (sourceExceedsDepth(code, maxDepth)) failDepth(); };
  const nativeEval = globalThis.eval;
  const evalMethods = {
    eval(code) {
      if (typeof code === "string") guardSource(code);
      return nativeEval(code);
    },
  };
  replaceMethod(globalThis, "eval", evalMethods.eval);
  const guardArgs = (args) => {
    let parameters = "";
    for (let i = 0; i < args.length; i++) {
      const text = toString(args[i]);
      args[i] = text;
      if (i < args.length - 1) parameters += (i === 0 ? "" : ",") + text;
    }
    if (args.length) {
      guardSource("(" + parameters + "\\n)");
      guardSource(args[args.length - 1]);
    }
  };
  const guardConstructor = (ctor) => {
    const wrapped = new Proxy(ctor, {
      __proto__: null,
      apply(target, receiver, args) {
        guardArgs(args);
        return apply(target, receiver, args);
      },
      construct(target, args, newTarget) {
        guardArgs(args);
        return construct(target, args, newTarget);
      },
    });
    replaceMethod(ctor.prototype, "constructor", wrapped);
    return wrapped;
  };
  const guardedFunction = guardConstructor(Function);
  for (const ctor of [(async function () {}).constructor, (function* () {}).constructor, (async function* () {}).constructor]) {
    guardConstructor(ctor);
    setPrototypeOf(ctor, guardedFunction);
  }
  replaceMethod(globalThis, "Function", guardedFunction);
});`;
