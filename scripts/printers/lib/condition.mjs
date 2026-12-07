// PrusaSlicer's and OrcaSlicer's `compatible_printers_condition`, the small expression language a preset uses to say
// which printers it goes with ("printer_notes=~/.*MK4.*/ and nozzle_diameter[0]==0.4"), parsed and evaluated here
// rather than with eval, read as the slicers' own parser reads it. An unknown variable throws: the preset isn't taken as
// compatible.

const TOKEN =
  /\s*(?:((?:\d+\.\d*|\d*\.\d+)(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|\d+)|("(?:[^"\\]|\\.)*")|([A-Za-z_][A-Za-z0-9_]*)|(==|!=|<>|<=|>=|=~|!~|&&|\|\||[<>!()[\]+\-*/%?:]))/y;
const WORDS = new Set(["and", "or", "not"]);
// The parsers' other keywords: their functions (min(), one_of() and the like) and statements, which aren't read here.
const KEYWORDS = new Set(
  "digits zdigits empty if int is_nil local inf else elsif endif global interpolate_table min max random regex_replace filament_change repeat round floor ceil one_of size".split(
    " ",
  ),
);

/** A string literal's text, as OrcaSlicer's and PrusaSlicer's parsers unescape one where they read it (string_, not in
 *  a choice they skip): only \r, \n, \" and \\. PrusaSlicer 2.5's and Bambu Studio's keep it as written. */
function literalText(quoted) {
  return quoted.slice(1, -1).replace(/\\(.)/g, (_, c) => {
    if (!'rn"\\'.includes(c)) throw new Error(`invalid escape sequence \\${c}`);
    return c === "r" ? "\r" : c === "n" ? "\n" : c;
  });
}

// The largest whole number Boost Spirit's real parser gathers a double's digits in (an unsigned 64-bit one), and how
// many of the whole part's it gathers (a double's max_digits10, 17), leading zeros among them.
const ACCUMULATOR_MAX = 2n ** 64n - 1n;
const WHOLE_DIGITS = 17;

/** A fraction literal's value as the parsers' Boost Spirit (1.83, 1.84) reads one (strict_double), undefined where it
 *  refuses it: the whole part's first 17 digits gathered into a whole number and its others counted, then the
 *  fraction's as far as that holds them, unless some were counted; that number then scaled by ten to the exponent, plus
 *  those counted, less the fraction digits gathered, by its table of powers of ten (real_impl.hpp's scale). A scale
 *  past 308, or under -614, it refuses; one that overflows within that reads as infinity, as it does in C++. So
 *  `000000000000000001e0` is 0, its 1 counted, not gathered. */
function fractionValue(literal) {
  const [, whole, fraction = "", exponent = "0"] = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(literal);
  const excess = Math.max(0, whole.length - WHOLE_DIGITS);
  let digits = BigInt(whole.slice(0, WHOLE_DIGITS) || "0");
  let gathered = 0;
  if (!excess)
    for (const d of fraction) {
      if (digits * 10n + BigInt(d) > ACCUMULATOR_MAX) break;
      digits = digits * 10n + BigInt(d);
      gathered++;
    }
  const scale = Number(exponent) + excess - gathered;
  const pow10 = (k) => Number(`1e${k}`);
  if (scale > 308 || scale < -614) return undefined;
  if (scale >= 0) return Number(digits) * pow10(scale);
  if (scale >= -307) return Number(digits) / pow10(-scale);
  // Below a double's least power of ten, in two steps, the number made in two parts first (compensate_roundoff).
  return (Number((digits / 10n) * 10n) + Number(digits % 10n)) / pow10(307) / pow10(-scale - 307);
}

function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    if (/\s/.test(src[i])) {
      i++;
      continue;
    }
    const last = out.at(-1);
    if (src[i] === "/" && last?.kind === "op" && (last.value === "=~" || last.value === "!~")) {
      let j = i + 1;
      while (j < src.length && src[j] !== "/") j += src[j] === "\\" ? 2 : 1;
      if (j >= src.length) throw new Error("unterminated regex");
      out.push({ kind: "re", value: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(src);
    if (!m || TOKEN.lastIndex === i) throw new Error(`bad token at ${JSON.stringify(src.slice(i, i + 20))}`);
    const [, num, string, ident, op] = m;
    // A number with neither a point nor an exponent is a whole one (int_), any other a fraction (strict_double). One
    // past an int, or a fraction scaled past what Spirit reads, the parsers refuse; a fraction's value is Spirit's.
    if (num !== undefined) {
      const integer = /^\d+$/.test(num);
      const value = integer ? Number(num) : fractionValue(num);
      if (value === undefined || (value > INT_RANGE[1] && integer)) throw new Error(`number out of range: ${num}`);
      out.push({ kind: "num", value, integer });
    } else if (string !== undefined) out.push({ kind: "str", value: string });
    else if (ident !== undefined) {
      // Keywords are lower case, as the parsers spell them.
      if (WORDS.has(ident)) out.push({ kind: "op", value: ident });
      else if (ident === "true" || ident === "false") out.push({ kind: "bool", value: ident === "true" });
      else out.push({ kind: "id", value: ident });
    } else out.push({ kind: "op", value: op });
    i = TOKEN.lastIndex;
  }
  return out;
}

const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const LEADING_NUMBER = new RegExp(`^${NUMBER}`);
const LEADING_INTEGER = /^[+-]?\d+/;

/** The number a C++ stream reads (operator>>) at the start of a text, as text; null where it reads none. As far as
 *  it's a number, but one it reads on into an exponent with no digits ("0.4e", "1E+") fails the read. */
function streamNumber(text, integers = false) {
  const number = (integers ? LEADING_INTEGER : LEADING_NUMBER).exec(text)?.[0];
  if (number === undefined) return null;
  return !integers && !/e/i.test(number) && /^e/i.test(text.slice(number.length)) ? null : number;
}

const INT_RANGE = [-(2 ** 31), 2 ** 31 - 1];
const DOUBLE_RANGE = [-Number.MAX_VALUE, Number.MAX_VALUE];

/** The value a stream reads into a double, or with `integers` an int: null where it reads none, and with `failed` past
 *  the type's range, which it reads as the range's end and fails (C++11 num_get): a single value's deserialize refuses
 *  that, a list's keeps the end. */
function streamValue(text, integers = false) {
  const number = streamNumber(text, integers);
  if (number === null) return { value: null, failed: true };
  const [min, max] = integers ? INT_RANGE : DOUBLE_RANGE;
  const value = Number(number);
  return value > max || value < min ? { value: value > max ? max : min, failed: true } : { value, failed: false };
}

/** A list setting's items as the slicers split one (std::getline at commas): no item after a trailing comma. */
const listItems = (text) => {
  const items = text.split(",");
  if (items.at(-1) === "") items.pop();
  return items;
};

/**
 * A list of numbers as the slicers read one from a profile (ConfigOptionFloats::deserialize): split at commas, no item
 * after a trailing one, each item read as far as it's a number and 0 where it isn't one, "nil" unreadable (null), which
 * a condition reading it refuses, and one past the double's range its end (streamValue). An empty text has no items;
 * OrcaSlicer's reader makes it a single 0 (`emptyIsZero`). With `integers`, each item is read as far as it's a whole
 * number, and within an int's range, as ConfigOptionInts does.
 */
export function slicerFloats(text, { emptyIsZero = false, integers = false } = {}) {
  if (text === "") return emptyIsZero ? [0] : [];
  return listItems(text).map((raw) => {
    const item = raw.trim();
    if (item === "nil") return null;
    return streamValue(item, integers).value ?? 0;
  });
}

/** A true-or-false setting as PrusaSlicer reads it loading a system bundle, substitutions on (set_deserialize_raw):
 *  1 or 0, nil for a list's item (refused elsewhere where the option can't hold one), and a word (looks_like_enum_value)
 *  true where it's enabled or on. Any other word is false, or for a list's item true where the option's default is one
 *  true item (`defaultTrue`): `true` isn't true. Undefined for text it refuses, which fails the bundle. */
export function prusaBool(type, text, defaultTrue = false) {
  const read = (raw, item) => {
    const flag = raw.trim();
    if (flag === "1" || flag === "0") return flag === "1";
    if (item && flag === "nil") return null;
    if (!/^[A-Za-z][\w-]{0,63}$/.test(flag)) return undefined;
    return /^(?:enabled|on)$/i.test(flag) || (item && defaultTrue);
  };
  if (type === "coBool") return read(text, false);
  const flags = listItems(text).map((item) => read(item, true));
  return flags.includes(undefined) ? undefined : flags;
}

/** A list of points as the slicers read one (ConfigOptionPoints::deserialize): points at commas, none after a trailing
 *  one, each "XxY", a coordinate read as far as it's a number (streamValue) and 0 where it isn't one or is left out. */
export function slicerPoints(text) {
  const coordinate = (part = "") => streamValue(part.trimStart()).value ?? 0;
  return listItems(text).map((item) => {
    const [x, y] = item.split("x");
    return [coordinate(x), coordinate(y)];
  });
}

/** One string as the slicers read it (unescape_string_cstyle): \n and \r unescaped, any other escaped character kept;
 *  undefined for a text ending in a lone backslash, which they refuse. */
function slicerString(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "\\") out += text[i];
    else if (++i === text.length) return undefined;
    else out += text[i] === "n" ? "\n" : text[i] === "r" ? "\r" : text[i];
  }
  return out;
}

/** A list of strings as the slicers read one (unescape_strings_cstyle): items split at semicolons, each one bare or in
 *  double quotes with \n, \r and \" escapes; undefined for a text they refuse. */
export function slicerStrings(text) {
  const out = [];
  let i = 0;
  const skipBlanks = () => {
    while (text[i] === " " || text[i] === "\t") i++;
    return i === text.length;
  };
  if (text === "" || skipBlanks()) return out;
  for (;;) {
    let word = "";
    if (text[i] === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] !== "\\") word += text[i];
        else if (++i === text.length) return undefined;
        else word += text[i] === "n" ? "\n" : text[i] === "r" ? "\r" : text[i];
      }
      if (i === text.length) return undefined;
      i++;
    } else for (; i < text.length && text[i] !== ";"; i++) word += text[i];
    out.push(word);
    if (i === text.length || skipBlanks()) return out;
    if (text[i] !== ";") return undefined;
    if (++i === text.length) return [...out, ""];
    if (skipBlanks()) return out;
  }
}

// The lists whose deserialize refuses a nil where the option isn't nullable ("Deserializing nil into a non-nullable
// object", Config.hpp, ConfigOptionEnumsGeneric's too), which fails the whole file.
const NIL_REFUSING = new Set(["coFloats", "coPercents", "coFloatsOrPercents", "coInts", "coEnums", "coBools"]);

/** Whether a list of that type, as the text the slicer makes of it, holds a nil, which its deserialize reads at commas. */
export const holdsNil = (type, text) =>
  NIL_REFUSING.has(type) &&
  String(text)
    .split(",")
    .some((item) => item.trim() === "nil");

/**
 * A setting's value as a condition reads it, from its text: read as the slicer reads its option's type (`type`, from
 * optionTypes.mjs; each type's deserialize in Config.hpp), then given to the condition as its placeholder parser gives
 * that type. `slicer` is "prusa" or "orca", where they differ; `enums`, the number each name of a list of enums stands
 * for (optionTypes.mjs); `emptyIsZero`, whether its list of numbers reads an empty text as a single 0 (OrcaSlicer's,
 * the default for "orca": slicerFloats). Undefined where a condition gets no value it can read: text the type refuses, PrusaSlicer's
 * lists of enums, and a float-or-percent given as a percent or naming a line width, which the slicer works out from
 * other settings.
 */
export function optionValue(type, key, text, slicer, enums, { emptyIsZero = slicer === "orca" } = {}) {
  const orca = slicer === "orca";
  // A single number, unread where the stream fails: none, or one past the type's range (1e309).
  const scalar = (integers = false) => {
    const { value, failed } = streamValue(text.trimStart(), integers);
    return failed ? undefined : value;
  };
  switch (type) {
    case "coBool": {
      // OrcaSlicer reads the first of a list too.
      const flag = orca ? text.split(",")[0].trim() : text;
      return flag === "1" ? true : flag === "0" ? false : undefined;
    }
    case "coBools": {
      const flags = listItems(text).map((item) => {
        const flag = item.trim();
        return flag === "1" ? true : flag === "0" ? false : flag === "nil" ? null : undefined;
      });
      return flags.includes(undefined) ? undefined : flags;
    }
    case "coInt":
      return scalar(true);
    case "coFloat":
    case "coPercent":
      return scalar();
    case "coFloatOrPercent":
      return text.includes("%") || key.endsWith(orca ? "line_width" : "extrusion_width") ? undefined : scalar();
    case "coInts":
      return slicerFloats(text, { integers: true });
    case "coFloats":
    case "coPercents":
      return slicerFloats(text, { emptyIsZero });
    case "coFloatsOrPercents":
      // Only OrcaSlicer's placeholder parser reads these; an item given as a percent is unreadable, as above.
      if (!orca || key.endsWith("line_width")) return undefined;
      return listItems(text).map((raw) => {
        const item = raw.trim();
        if (item === "nil" || item.includes("%")) return null;
        const number = streamNumber(item);
        return number === null ? 0 : Number(number);
      });
    case "coString":
      return slicerString(text);
    case "coStrings":
      return slicerStrings(text);
    case "coEnum":
      return text;
    case "coPoint": {
      // Read as "x,y" or "XxY" (deserialize's sscanf), given as "x,y" (serialize). A coordinate %lf would read another
      // way (hexadecimal, infinity, nan) is left unread.
      if (/(?:^|[,x])\s*[+-]?(?:0x\.?[\da-f]|inf|nan)/i.test(text)) return undefined;
      const m = new RegExp(String.raw`^\s*(${NUMBER})\s*[,x]\s*(${NUMBER})\s*$`).exec(text);
      return m ? `${numberText(Number(m[1]))},${numberText(Number(m[2]))}` : undefined;
    }
    case "coPoints":
      // As slicerPoints reads them, an item given as "[x, y]" (to_string). OrcaSlicer refuses one holding |, ; or .., a
      // bed exclusion's.
      if (orca && /[|;]|\.\./.test(text)) return undefined;
      return slicerPoints(text).map(([x, y]) => `[${numberText(x)}, ${numberText(y)}]`);
    case "coEnums": {
      // Only OrcaSlicer's placeholder parser reads one, an item as the number its name stands for; a name the enum
      // doesn't have is text the slicer refuses.
      if (!orca || !enums) return undefined;
      const items = listItems(text).map((raw) => {
        const item = raw.trim();
        return item === "nil" ? null : Object.hasOwn(enums, item) ? enums[item] : undefined;
      });
      return items.includes(undefined) ? undefined : items;
    }
    default:
      return undefined;
  }
}

/** A number as the placeholder parser writes a fraction to compare it with text (std::ostream's default, as printf's %g
 *  with 6 significant digits): "0.4" == 0.4 holds, and 123.4567 reads "123.457". */
function numberText(x) {
  if (x === 0 || !Number.isFinite(x)) return String(x);
  const exponent = Number(x.toExponential(5).split("e")[1]);
  const trim = (digits) => (digits.includes(".") ? digits.replace(/\.?0+$/, "") : digits);
  if (exponent < -4 || exponent >= 6) {
    const [mantissa] = x.toExponential(5).split("e");
    return `${trim(mantissa)}e${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  return trim(x.toFixed(5 - exponent));
}

// The types whose values the placeholder parser gives as whole numbers (an enum list's item as its number, in
// OrcaSlicer), and the lists OrcaSlicer reads without an index.
const INTEGER_TYPES = new Set(["coInt", "coInts", "coEnums"]);
// The types PrusaSlicer 2.5's parser gives a value of (scalar_ and vector_variable_reference): any other, an enum's,
// it refuses ("Unknown scalar variable type").
const PRUSA25_READS = new Set(
  ["Float", "Int", "String", "Percent", "Point", "Bool"]
    .flatMap((t) => [`co${t}`, `co${t}s`])
    .concat("coFloatOrPercent"),
);
const UNINDEXED_LISTS = new Set(["coFloats", "coFloatsOrPercents"]);

// Values as the placeholder parser types them: { t: "int" | "double" | "bool" | "string", v }. A number of a setting
// whose type isn't known (eufyMake's) is a fraction marked `untyped`, which may index a list where it's a whole one.
const isNumeric = (x) => x.t === "int" || x.t === "double";
/** A value as the parser writes it beside text (expr::to_string): a whole number as std::to_string does. */
function asText(x) {
  if (x.t === "int") return String(x.v);
  if (x.t === "double") return numberText(x.v);
  if (x.t === "bool") return x.v ? "true" : "false";
  return x.v;
}

export class Condition {
  constructor(src) {
    this.tokens = tokenize(src);
    this.at = 0;
    this.ast = this.conditional();
    if (this.at !== this.tokens.length) throw new Error("trailing tokens");
  }

  peek() {
    return this.tokens[this.at] ?? { kind: null, value: null };
  }

  isOp(...values) {
    const t = this.peek();
    return t.kind === "op" && values.includes(t.value);
  }

  take() {
    return this.tokens[this.at++] ?? { kind: null, value: null };
  }

  expect(value) {
    const t = this.take();
    if (t.kind !== "op" || t.value !== value) throw new Error(`missing ${value}`);
  }

  // The parsers' grammar, level by level, loosest first.
  conditional() {
    const test = this.or();
    if (!this.isOp("?")) return test;
    this.take();
    const yes = this.conditional();
    this.expect(":");
    return ["if", test, yes, this.conditional()];
  }

  or() {
    let node = this.and();
    while (this.isOp("or", "||")) {
      this.take();
      node = ["or", node, this.and()];
    }
    return node;
  }

  and() {
    let node = this.equality();
    while (this.isOp("and", "&&")) {
      this.take();
      node = ["and", node, this.equality()];
    }
    return node;
  }

  equality() {
    let node = this.relational();
    while (this.isOp("==", "!=", "<>", "=~", "!~")) {
      const op = this.take().value;
      if (op === "=~" || op === "!~") {
        const re = this.take();
        if (re.kind !== "re") throw new Error(`no pattern after ${op}`);
        node = ["match", op, node, re.value];
      } else node = ["cmp", op === "<>" ? "!=" : op, node, this.relational()];
    }
    return node;
  }

  relational() {
    let node = this.additive();
    while (this.isOp("<=", ">=", "<", ">")) node = ["cmp", this.take().value, node, this.additive()];
    return node;
  }

  additive() {
    let node = this.multiplicative();
    while (this.isOp("+", "-")) node = ["arith", this.take().value, node, this.multiplicative()];
    return node;
  }

  multiplicative() {
    let node = this.unary();
    while (this.isOp("*", "/", "%")) node = ["arith", this.take().value, node, this.unary()];
    return node;
  }

  unary() {
    const t = this.take();
    if (t.kind === "op") {
      if (t.value === "(") {
        const node = this.conditional();
        this.expect(")");
        return node;
      }
      if (t.value === "-") return ["neg", this.unary()];
      // A plus passes any value on as it is (FactorActions::expr_).
      if (t.value === "+") return this.unary();
      if (t.value === "!" || t.value === "not") return ["not", this.unary()];
    }
    if (t.kind === "num") return ["lit", { t: t.integer ? "int" : "double", v: t.value }];
    if (t.kind === "str") return ["str", t.value];
    if (t.kind === "bool") return ["lit", { t: "bool", v: t.value }];
    if (t.kind === "id") {
      if (KEYWORDS.has(t.value)) throw new Error(`${t.value} isn't read here`);
      if (!this.isOp("[")) return ["var", t.value, null];
      this.take();
      const index = this.additive();
      this.expect("]");
      return ["var", t.value, index];
    }
    throw new Error(`unexpected ${t.kind} ${t.value}`);
  }

  /**
   * Whether the printer whose settings are `env` matches, by its slicer's rules: `types`, the slicer's option types by
   * key, says which settings are whole numbers and which lists it reads without an index; `prusa`, that it indexes as
   * PrusaSlicer does. Without them, as leniently as any slicer reads a setting (eufyMake's bundles don't say which
   * settings are lists). `prusa25`: as PrusaSlicer 2.5's parser reads it (eufyMake Studio's): a ternary's two choices
   * both read, whichever is taken, and an index on a setting `types` says is a single value refused. `bambu`: as Bambu
   * Studio's reads it (Creality Print's and QIDI Studio's too): both choices read, and an index on any single value
   * refused. A condition that doesn't come to true or false throws, as the slicers refuse it.
   */
  test(env, { types = new Map(), prusa = false, prusa25 = false, bambu = false } = {}) {
    const value = this.evaluate({ env, types, prusa, prusa25, bambu }, this.ast);
    if (value.t !== "bool") throw new Error("a condition that isn't true or false");
    return value.v;
  }

  /** A setting's value as the parser types it. */
  typed(ctx, name, x) {
    if (typeof x === "boolean") return { t: "bool", v: x };
    if (typeof x === "string") return { t: "string", v: x };
    if (typeof x !== "number") throw new Error(`${name} isn't a value a condition reads`);
    const type = ctx.types.get(name);
    if (!type) return { t: "double", v: x, untyped: true };
    return { t: INTEGER_TYPES.has(type) ? "int" : "double", v: x };
  }

  evaluate(ctx, node) {
    switch (node[0]) {
      case "or":
      case "and": {
        // Both read, as the slicers read every operand: one that can't be (a sign on text, a pattern that isn't one) is
        // refused even where the other decides. Only on true or false values (logical_op).
        const [a, b] = [this.evaluate(ctx, node[1]), this.evaluate(ctx, node[2])];
        if (a.t !== "bool" || b.t !== "bool") throw new Error(`${node[0]} of a value that isn't true or false`);
        return { t: "bool", v: node[0] === "or" ? a.v || b.v : a.v && b.v };
      }
      case "not": {
        const value = this.evaluate(ctx, node[1]);
        if (value.t !== "bool") throw new Error("not of a value that isn't true or false");
        return { t: "bool", v: !value.v };
      }
      case "if": {
        // Only the branch taken is read, as the parser skips the other; both where it reads both as it parses them
        // (PrusaSlicer 2.5's and Bambu Studio's ternary_op), one it can't read refused even where it isn't taken.
        const test = this.evaluate(ctx, node[1]);
        if (ctx.prusa25 || ctx.bambu) {
          const [yes, no] = [this.evaluate(ctx, node[2]), this.evaluate(ctx, node[3])];
          if (test.t !== "bool") throw new Error("a choice on a value that isn't true or false");
          return test.v ? yes : no;
        }
        if (test.t !== "bool") throw new Error("a choice on a value that isn't true or false");
        return this.evaluate(ctx, test.v ? node[2] : node[3]);
      }
      case "lit":
        return node[1];
      case "str":
        return { t: "string", v: ctx.prusa25 || ctx.bambu ? node[1].slice(1, -1) : literalText(node[1]) };
      case "neg": {
        const value = this.evaluate(ctx, node[1]);
        if (!isNumeric(value)) throw new Error("- of a value that isn't a number");
        return { ...value, v: -value.v };
      }
      case "arith":
        return this.arithmetic(node[1], this.evaluate(ctx, node[2]), this.evaluate(ctx, node[3]));
      case "var":
        return this.variable(ctx, node);
      case "match": {
        const subject = this.evaluate(ctx, node[2]);
        if (subject.t !== "string") throw new Error("a pattern matches only text");
        const hit = new RegExp(`^(?:${node[3]})$`, "s").test(subject.v);
        return { t: "bool", v: node[1] === "=~" ? hit : !hit };
      }
      case "cmp":
        return { t: "bool", v: this.compare(node[1], this.evaluate(ctx, node[2]), this.evaluate(ctx, node[3])) };
      default:
        throw new Error(`unknown node ${node[0]}`);
    }
  }

  /** A setting, or one item of a list setting, by each slicer's indexing. */
  variable(ctx, [, name, indexNode]) {
    if (!Object.hasOwn(ctx.env, name)) throw new Error(`unknown variable ${name}`);
    const value = ctx.env[name];
    // An index is read and must be a whole number on a single value too (evaluate_index): typed as one, or a setting
    // of no known type whose value is one.
    let index = 0;
    if (indexNode) {
      const i = this.evaluate(ctx, indexNode);
      if (!(i.t === "int" || (i.untyped && Number.isInteger(i.v)))) throw new Error("an index is a whole number");
      index = i.v;
    }
    // PrusaSlicer 2.5 goes by the option's type, which a list type's name ends in "s" for, whether the value is given
    // as one or not (eufyMake's single nozzle is a number): an index on a single value refused ("Trying to index a
    // scalar variable"), and a list read without one ("Referencing a vector variable when scalar is expected").
    const type = ctx.types.get(name);
    const declared = ctx.prusa25 && type ? (type.endsWith("s") ? "list" : "single") : null;
    if (!indexNode && declared === "list") throw new Error(`${name} is a list, read without an index`);
    if (indexNode && declared === "single") throw new Error(`${name} is a single value, not a list to index`);
    if (declared && !PRUSA25_READS.has(type)) throw new Error(`${name} is of a type PrusaSlicer 2.5 doesn't read`);
    if (!Array.isArray(value)) {
      // PrusaSlicer refuses an index on a single value (store_variable_index), as Bambu Studio does
      // (vector_variable_reference); OrcaSlicer reads past it.
      if (indexNode && (ctx.prusa || ctx.bambu)) throw new Error(`${name} is a single value, not a list to index`);
      return this.typed(ctx, name, value);
    }
    // A list without an index: PrusaSlicer refuses it; OrcaSlicer reads a list of numbers at the first extruder, and
    // refuses any other.
    if (!indexNode && (ctx.prusa || (type && !UNINDEXED_LISTS.has(type))))
      throw new Error(`${name} is a list, read without an index`);
    // PrusaSlicer refuses an index before the start; OrcaSlicer reads its first value there.
    if (index < 0 && ctx.prusa) throw new Error(`a negative index of ${name}`);
    if (!value.length) throw new Error(`indexing an empty vector variable ${name}`);
    // Past the end, the first value, as both read it.
    const item = index >= 0 && index < value.length ? value[index] : value[0];
    // One the profile gave that the slicer won't read (null) isn't any value.
    if (item === null || item === undefined) throw new Error(`${name}[${index}] isn't readable`);
    return this.typed(ctx, name, item);
  }

  /** `+ - * / %` as the parser works them: on two whole numbers a whole one (division truncated), else a fraction; a
   *  plus beside text joins them as text. */
  arithmetic(op, a, b) {
    if (op === "+" && (a.t === "string" || b.t === "string")) return { t: "string", v: asText(a) + asText(b) };
    if (!isNumeric(a) || !isNumeric(b)) throw new Error(`${op} of a value that isn't a number`);
    if ((op === "/" || op === "%") && b.v === 0) throw new Error("division by zero");
    // A fraction of no known type keeps the result marked as one, so it may still index as a whole number.
    const fraction = (a.t === "double" && !a.untyped) || (b.t === "double" && !b.untyped);
    const untyped = !fraction && (a.untyped || b.untyped);
    const whole = !fraction && !untyped;
    const v =
      op === "+"
        ? a.v + b.v
        : op === "-"
          ? a.v - b.v
          : op === "*"
            ? a.v * b.v
            : op === "/"
              ? whole
                ? Math.trunc(a.v / b.v)
                : a.v / b.v
              : a.v % b.v;
    return whole ? { t: "int", v } : { t: "double", v, ...(untyped ? { untyped } : {}) };
  }

  /** Two values compared as compare_op does: numbers as numbers (fractions equal within 1e-8, ordered strictly), true or
   *  false only as equal or not to another such, anything else as text where either is text. */
  compare(op, a, b) {
    if (isNumeric(a) && isNumeric(b)) {
      const whole = a.t === "int" && b.t === "int";
      const equal = whole ? a.v === b.v : Math.abs(a.v - b.v) < 1e-8;
      if (op === "==") return equal;
      if (op === "!=") return !equal;
      if (op === "<") return a.v < b.v;
      if (op === ">") return a.v > b.v;
      return op === "<=" ? !(a.v > b.v) : !(a.v < b.v);
    }
    if (a.t === "bool" && b.t === "bool") {
      if (op !== "==" && op !== "!=") throw new Error("true or false values only compare as equal or not");
      return op === "==" ? a.v === b.v : a.v !== b.v;
    }
    if (a.t !== "string" && b.t !== "string") throw new Error("these values can't compare");
    const [x, y] = [asText(a), asText(b)];
    if (op === "==") return x === y;
    if (op === "!=") return x !== y;
    if (op === "<") return x < y;
    if (op === ">") return x > y;
    return op === "<=" ? !(x > y) : !(x < y);
  }
}
