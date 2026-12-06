// PrusaSlicer's and OrcaSlicer's `compatible_printers_condition`, the small expression language a preset uses to say
// which printers it goes with ("printer_notes=~/.*MK4.*/ and nozzle_diameter[0]==0.4"), parsed and evaluated here
// rather than with eval, read as the slicers' own parser reads it. An unknown variable throws: the preset isn't taken as
// compatible.

const TOKEN =
  /\s*(?:(\d+\.\d*|\d*\.\d+|\d+)|("(?:[^"\\]|\\.)*")|([A-Za-z_][A-Za-z0-9_]*)|(==|!=|<=|>=|=~|!~|&&|\|\||[<>!()[\]+-]))/y;
const WORDS = new Set(["and", "or", "not"]);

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
    // A number without a point is a whole one (int_), with one a fraction (strict_double).
    if (num !== undefined) out.push({ kind: "num", value: Number(num), integer: !num.includes(".") });
    else if (string !== undefined) out.push({ kind: "str", value: JSON.parse(string) });
    else if (ident !== undefined) {
      const low = ident.toLowerCase();
      if (WORDS.has(low)) out.push({ kind: "op", value: low });
      else if (low === "true" || low === "false") out.push({ kind: "bool", value: low === "true" });
      else out.push({ kind: "id", value: ident });
    } else out.push({ kind: "op", value: op });
    i = TOKEN.lastIndex;
  }
  return out;
}

const LEADING_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i;
const LEADING_INTEGER = /^[+-]?\d+/;

/** A list setting's items as the slicers split one (std::getline at commas): no item after a trailing comma. */
const listItems = (text) => {
  const items = text.split(",");
  if (items.at(-1) === "") items.pop();
  return items;
};

/**
 * A list of numbers as the slicers read one from a profile (ConfigOptionFloats::deserialize): split at commas, no item
 * after a trailing one, each item read as far as it's a number and 0 where it isn't one, "nil" unreadable (null), which
 * a condition reading it refuses. An empty text has no items; OrcaSlicer's reader makes it a single 0 (`emptyIsZero`).
 * With `integers`, each item is read as far as it's a whole number, as ConfigOptionInts does.
 */
export function slicerFloats(text, { emptyIsZero = false, integers = false } = {}) {
  if (text === "") return emptyIsZero ? [0] : [];
  return listItems(text).map((raw) => {
    const item = raw.trim();
    if (item === "nil") return null;
    const number = (integers ? LEADING_INTEGER : LEADING_NUMBER).exec(item);
    return number ? Number(number[0]) : 0;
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
function slicerStrings(text) {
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

/**
 * A setting's value as a condition reads it, from its text: read as the slicer reads its option's type (`type`, from
 * optionTypes.mjs; each type's deserialize in Config.hpp), then given to the condition as its placeholder parser gives
 * that type. `slicer` is "prusa" or "orca", where they differ. Undefined where a condition gets no value it can read:
 * text the type refuses, points and lists of enums, and a float-or-percent given as a percent or naming a line width,
 * which the slicer works out from other settings.
 */
export function optionValue(type, key, text, slicer) {
  const orca = slicer === "orca";
  const scalar = (pattern) => {
    const number = pattern.exec(text.trimStart());
    return number ? Number(number[0]) : undefined;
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
      return scalar(LEADING_INTEGER);
    case "coFloat":
    case "coPercent":
      return scalar(LEADING_NUMBER);
    case "coFloatOrPercent":
      return text.includes("%") || key.endsWith(orca ? "line_width" : "extrusion_width")
        ? undefined
        : scalar(LEADING_NUMBER);
    case "coInts":
      return slicerFloats(text, { integers: true });
    case "coFloats":
    case "coPercents":
      return slicerFloats(text, { emptyIsZero: orca });
    case "coFloatsOrPercents":
      // Only OrcaSlicer's placeholder parser reads these; an item given as a percent is unreadable, as above.
      if (!orca || key.endsWith("line_width")) return undefined;
      return listItems(text).map((raw) => {
        const item = raw.trim();
        if (item === "nil" || item.includes("%")) return null;
        const number = LEADING_NUMBER.exec(item);
        return number ? Number(number[0]) : 0;
      });
    case "coString":
      return slicerString(text);
    case "coStrings":
      return slicerStrings(text);
    case "coEnum":
      return text;
    default:
      return undefined;
  }
}

const isNumber = (x) => typeof x === "number";
/** A number as the placeholder parser writes one to compare it with text (std::ostream's default, as printf's %g with
 *  6 significant digits): "0.4" == 0.4 holds, and 123.4567 reads "123.457". */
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
// The placeholder parser compares as text when either side is text: a whole number (an integer option's, the count of
// extruders, one written without a point) as std::to_string writes it, any other as above.
const asText = (x, integer) => (isNumber(x) ? (integer ? String(x) : numberText(x)) : String(x));
// The types whose values the placeholder parser reads as whole numbers, and the lists OrcaSlicer reads without an index.
const INTEGER_TYPES = new Set(["coInt", "coInts"]);
const UNINDEXED_LISTS = new Set(["coFloats", "coFloatsOrPercents"]);

export class Condition {
  constructor(src) {
    this.tokens = tokenize(src);
    this.at = 0;
    this.ast = this.or();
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

  or() {
    let node = this.and();
    while (this.isOp("or", "||")) {
      this.take();
      node = ["or", node, this.and()];
    }
    return node;
  }

  and() {
    let node = this.unary();
    while (this.isOp("and", "&&")) {
      this.take();
      node = ["and", node, this.unary()];
    }
    return node;
  }

  unary() {
    if (this.isOp("not", "!")) {
      this.take();
      return ["not", this.unary()];
    }
    return this.compare();
  }

  compare() {
    const left = this.primary();
    if (this.isOp("==", "!=", "<", ">", "<=", ">=", "=~", "!~")) {
      const op = this.take().value;
      return ["cmp", op, left, this.primary()];
    }
    return left;
  }

  primary() {
    const t = this.take();
    if (t.kind === "op" && t.value === "(") {
      const node = this.or();
      const close = this.take();
      if (close.kind !== "op" || close.value !== ")") throw new Error("missing )");
      return node;
    }
    if (t.kind === "op" && (t.value === "-" || t.value === "+"))
      return [t.value === "-" ? "neg" : "pos", this.primary()];
    if (t.kind === "num") return ["lit", t.value, t.integer];
    if (t.kind === "str" || t.kind === "bool" || t.kind === "re") return ["lit", t.value];
    if (t.kind === "id") {
      if (this.isOp("[")) {
        this.take();
        // An expression, as there (nozzle_diameter[num_extruders]): whether it's a whole number is known only once read.
        const index = this.primary();
        const close = this.take();
        if (close.kind !== "op" || close.value !== "]") throw new Error("missing ]");
        return ["var", t.value, index];
      }
      return ["var", t.value, null];
    }
    throw new Error(`unexpected ${t.kind} ${t.value}`);
  }

  /**
   * Whether the printer whose settings are `env` matches, by its slicer's rules: `types`, the slicer's option types by
   * key, says which settings are whole numbers and which lists it reads without an index; `prusa`, that it indexes as
   * PrusaSlicer does. Without them, as leniently as any slicer reads a setting (eufyMake's bundles don't say which
   * settings are lists).
   */
  test(env, { types = new Map(), prusa = false } = {}) {
    // The slicers take a condition whose value reads "true" (process_macro's text), so a number never holds.
    const value = this.evaluate({ env, types, prusa }, this.ast);
    return value === true || value === "true";
  }

  /** Whether `node` comes to a whole number as the placeholder parser types it. */
  integer(ctx, node) {
    if (node[0] === "lit") return node[2] === true;
    if (node[0] === "var") return INTEGER_TYPES.has(ctx.types.get(node[1]));
    if (node[0] === "neg" || node[0] === "pos") return this.integer(ctx, node[1]);
    return false;
  }

  evaluate(ctx, node) {
    switch (node[0]) {
      case "or":
      case "and": {
        // Both read, as the slicers read every operand: one that can't be (a sign on text, a pattern that isn't one) is
        // refused even where the other decides.
        const [a, b] = [this.evaluate(ctx, node[1]), this.evaluate(ctx, node[2])];
        // Only on true or false values (logical_op).
        if (typeof a !== "boolean" || typeof b !== "boolean")
          throw new Error(`${node[0]} of a value that isn't true or false`);
        return node[0] === "or" ? a || b : a && b;
      }
      case "not": {
        const value = this.evaluate(ctx, node[1]);
        if (typeof value !== "boolean") throw new Error("not of a value that isn't true or false");
        return !value;
      }
      case "lit":
        return node[1];
      case "neg":
      case "pos": {
        const value = this.evaluate(ctx, node[1]);
        if (!isNumber(value)) throw new Error(`${node[0] === "neg" ? "-" : "+"} of a value that isn't a number`);
        return node[0] === "neg" ? -value : value;
      }
      case "var": {
        const [, name] = node;
        if (!Object.hasOwn(ctx.env, name)) throw new Error(`unknown variable ${name}`);
        const value = ctx.env[name];
        // An index is read and must be a whole number on a single value too.
        const index = node[2] ? this.evaluate(ctx, node[2]) : 0;
        if (!Number.isInteger(index)) throw new Error("an index is a whole number");
        if (!Array.isArray(value)) {
          // PrusaSlicer refuses an index on a single value (store_variable_index); OrcaSlicer reads past it.
          if (node[2] && ctx.prusa) throw new Error(`${name} is a single value, not a list to index`);
          return value;
        }
        // A list without an index: PrusaSlicer refuses it; OrcaSlicer reads a list of numbers at the first extruder,
        // and refuses any other.
        const type = ctx.types.get(name);
        if (!node[2] && (ctx.prusa || (type && !UNINDEXED_LISTS.has(type))))
          throw new Error(`${name} is a list, read without an index`);
        // PrusaSlicer refuses an index before the start; OrcaSlicer reads its first value there.
        if (index < 0 && ctx.prusa) throw new Error(`a negative index of ${name}`);
        if (!value.length) throw new Error(`indexing an empty vector variable ${name}`);
        // Past the end, the first value, as both read it.
        const item = index >= 0 && index < value.length ? value[index] : value[0];
        // One the profile gave that the slicer won't read (null) isn't any value.
        if (item === null || item === undefined) throw new Error(`${name}[${index}] isn't readable`);
        return item;
      }
      case "cmp": {
        const a = this.evaluate(ctx, node[2]);
        const b = this.evaluate(ctx, node[3]);
        const op = node[1];
        if (op === "=~" || op === "!~") {
          const hit = new RegExp(`^(?:${b})$`, "s").test(String(a));
          return op === "=~" ? hit : !hit;
        }
        // Numbers equal within 1e-8, and order strictly: 0.4 < 0.4000000001 holds while they're equal, as there.
        const numbers = isNumber(a) && isNumber(b);
        // True or false only equal another such, and other values compare as text only beside text (compare_op).
        if (typeof a === "boolean" && typeof b === "boolean") {
          if (op !== "==" && op !== "!=") throw new Error("true or false values only compare as equal or not");
          return op === "==" ? a === b : a !== b;
        }
        if (!numbers && typeof a !== "string" && typeof b !== "string") throw new Error("these values can't compare");
        const [x, y] = numbers
          ? [a, b]
          : [asText(a, this.integer(ctx, node[2])), asText(b, this.integer(ctx, node[3]))];
        if (op === "==") return numbers ? Math.abs(a - b) < 1e-8 : x === y;
        if (op === "!=") return numbers ? !(Math.abs(a - b) < 1e-8) : x !== y;
        if (op === "<") return x < y;
        if (op === ">") return x > y;
        if (op === "<=") return !(x > y);
        return !(x < y);
      }
      default:
        throw new Error(`unknown node ${node[0]}`);
    }
  }
}
