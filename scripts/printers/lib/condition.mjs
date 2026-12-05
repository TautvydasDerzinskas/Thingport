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
    if (num !== undefined) out.push({ kind: "num", value: Number(num) });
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

/**
 * A list of numbers as the slicers read one from a profile (ConfigOptionFloats::deserialize): split at commas, no item
 * after a trailing one, each item read as far as it's a number and 0 where it isn't one, "nil" unreadable (null), which
 * a condition reading it refuses. An empty text has no items; OrcaSlicer's reader makes it a single 0 (`emptyIsZero`).
 */
export function slicerFloats(text, { emptyIsZero = false } = {}) {
  if (text === "") return emptyIsZero ? [0] : [];
  const items = text.split(",");
  if (items.at(-1) === "") items.pop();
  return items.map((raw) => {
    const item = raw.trim();
    if (item === "nil") return null;
    const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(item);
    return number ? Number(number[0]) : 0;
  });
}

const isNumber = (x) => typeof x === "number";
// The placeholder parser compares as text when either side is text ("0.4" == 0.4 holds).
const asText = (x) => (isNumber(x) ? x.toFixed(6).replace(/\.?0+$/, "") : String(x));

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
    if (t.kind === "num" || t.kind === "str" || t.kind === "bool" || t.kind === "re") return ["lit", t.value];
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

  /** Whether the printer whose settings are `env` matches. */
  test(env) {
    return Boolean(this.evaluate(env, this.ast));
  }

  evaluate(env, node) {
    switch (node[0]) {
      case "or":
      case "and": {
        // Both read, as the slicers read every operand: one that can't be (a sign on text, a pattern that isn't one) is
        // refused even where the other decides.
        const [a, b] = [this.evaluate(env, node[1]), this.evaluate(env, node[2])];
        return node[0] === "or" ? Boolean(a || b) : Boolean(a && b);
      }
      case "not":
        return !this.evaluate(env, node[1]);
      case "lit":
        return node[1];
      case "neg":
      case "pos": {
        const value = this.evaluate(env, node[1]);
        if (!isNumber(value)) throw new Error(`${node[0] === "neg" ? "-" : "+"} of a value that isn't a number`);
        return node[0] === "neg" ? -value : value;
      }
      case "var": {
        if (!Object.hasOwn(env, node[1])) throw new Error(`unknown variable ${node[1]}`);
        const value = env[node[1]];
        // An index is read and must be a whole number on a single value too, which reads as a list of one: a list of
        // one item can't be told from one here (eufyMake's bundles don't say which settings are lists).
        const index = node[2] ? this.evaluate(env, node[2]) : 0;
        if (!Number.isInteger(index)) throw new Error("an index is a whole number");
        if (!Array.isArray(value)) return value;
        if (!value.length) throw new Error(`indexing an empty vector variable ${node[1]}`);
        // Before the start or past the end, the first value, as the slicers read it.
        const item = index >= 0 && index < value.length ? value[index] : value[0];
        // One the profile gave that the slicer won't read (null) isn't any value.
        if (item === null || item === undefined) throw new Error(`${node[1]}[${index}] isn't readable`);
        return item;
      }
      case "cmp": {
        const a = this.evaluate(env, node[2]);
        const b = this.evaluate(env, node[3]);
        const op = node[1];
        if (op === "=~" || op === "!~") {
          const hit = new RegExp(`^(?:${b})$`, "s").test(String(a));
          return op === "=~" ? hit : !hit;
        }
        // Numbers equal within 1e-8, and order strictly: 0.4 < 0.4000000001 holds while they're equal, as there.
        const numbers = isNumber(a) && isNumber(b);
        const [x, y] = numbers ? [a, b] : [asText(a), asText(b)];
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
