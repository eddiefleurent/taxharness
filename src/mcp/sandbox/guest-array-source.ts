export const GUEST_ARRAY_SOURCE = `
  const ArrayCtor = Array;
  const speciesKey = Symbol.species;
  const primitiveKey = Symbol.toPrimitive;
  const arrayProto = ArrayCtor.prototype;
  const object = (value) => {
    if (value === null || value === undefined) throw new TypeErrorCtor("Cannot convert undefined or null to object");
    return ObjectCtor(value);
  };
  const arraySpecies = (original) => {
    if (!isArray(original)) return [];
    let ctor = original.constructor;
    if (isObject(ctor)) {
      ctor = ctor[speciesKey];
      if (ctor === null) ctor = undefined;
    }
    return ctor === undefined ? [] : construct(ctor, [0]);
  };
  const flatten = (source, length, depth, mapper, thisArg) => {
    const target = arraySpecies(source);
    let targetIndex = 0;
    let frame = { source, length, index: 0, depth, level: 1, parent: null };
    while (frame) {
      if (frame.index >= frame.length) {
        frame = frame.parent;
        continue;
      }
      const index = frame.index++;
      if (!(index in frame.source)) continue;
      let item = frame.source[index];
      if (mapper && !frame.parent) item = apply(mapper, thisArg, [item, index, source]);
      if (frame.depth > 0 && isArray(item)) {
        if (frame.level >= maxDepth) failDepth();
        frame = { source: item, length: toLength(item.length), index: 0, depth: frame.depth - 1, level: frame.level + 1, parent: frame };
      } else {
        if (targetIndex >= 9007199254740991) throw new TypeErrorCtor("Array is too long");
        define(target, targetIndex++, { __proto__: null, value: item, writable: true, enumerable: true, configurable: true });
      }
    }
    return target;
  };
  const active = new SetCtor();
  const objectTag = ObjectCtor.prototype.toString;
  const joinTarget = (value) => {
    const method = value.join;
    return typeof method === "function" ? method : objectTag;
  };
  const joined = (source, separator, locale) => {
    let frame = null;
    const enter = (target, delimiter, local, length) => {
      if (has(active, target)) return;
      const level = frame ? frame.level + 1 : 1;
      if (level > maxDepth) failDepth();
      add(active, target);
      frame = { target, delimiter, local, length, index: 0, level, parent: frame };
    };
    const initialLength = toLength(source.length);
    const initialSeparator = locale || separator === undefined ? "," : toString(separator);
    enter(source, initialSeparator, locale, initialLength);
    let output = "";
    try {
      while (frame) {
        if (frame.index >= frame.length) {
          remove(active, frame.target);
          frame = frame.parent;
          continue;
        }
        if (frame.index > 0) output += frame.delimiter;
        const value = frame.target[frame.index++];
        if (value === null || value === undefined) continue;
        if (frame.local) {
          const method = value.toLocaleString;
          if (method === localeMethod && isObject(value)) enter(value, ",", true, toLength(value.length));
          else output += toString(apply(method, value, []));
          continue;
        }
        if (!isObject(value)) {
          output += toString(value);
          continue;
        }
        const exotic = value[primitiveKey];
        if (exotic !== undefined && exotic !== null) {
          const result = apply(exotic, value, ["string"]);
          if (isObject(result)) throw new TypeErrorCtor("Cannot convert object to primitive value");
          output += toString(result);
          continue;
        }
        let method = value.toString;
        if (method === stringMethod) method = joinTarget(value);
        if (method === joinMethod) {
          enter(value, ",", false, toLength(value.length));
          continue;
        }
        let result = typeof method === "function" ? apply(method, value, []) : value;
        if (isObject(result)) {
          method = value.valueOf;
          if (method === joinMethod) {
            enter(value, ",", false, toLength(value.length));
            continue;
          }
          result = typeof method === "function" ? apply(method, value, []) : value;
        }
        if (isObject(result)) throw new TypeErrorCtor("Cannot convert object to primitive value");
        output += toString(result);
      }
      return output;
    } finally {
      while (frame) {
        remove(active, frame.target);
        frame = frame.parent;
      }
    }
  };
  const arrayMethods = {
    flat(depth = undefined) {
      const source = object(this);
      const length = toLength(source.length);
      return flatten(source, length, depth === undefined ? 1 : toInteger(depth));
    },
    flatMap(mapper, thisArg = undefined) {
      const source = object(this);
      const length = toLength(source.length);
      if (typeof mapper !== "function") throw new TypeErrorCtor("Mapper must be callable");
      return flatten(source, length, 1, mapper, thisArg);
    },
    join(separator) { return joined(object(this), separator, false); },
    toString() {
      const target = object(this);
      return apply(joinTarget(target), target, []);
    },
    toLocaleString() { return joined(object(this), undefined, true); },
  };
  const { join: joinMethod, toString: stringMethod, toLocaleString: localeMethod } = arrayMethods;
  for (const key of objectKeys(arrayMethods)) replaceMethod(arrayProto, key, arrayMethods[key]);
`;
