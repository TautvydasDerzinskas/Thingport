// What a plate's objects cover of the bed, seen from above: a grid of 1 mm cells, each taken where a printed triangle
// is over it, and how far each free cell is from a taken one. A wipe tower is tested against this, as an object's
// bounds can cover the whole bed while it leaves most of it free (a plate of baubles). A bed past any printer's gets
// larger cells, so a file's bed size can't make the grid any bigger than MAX_CELLS.

import type { BedBox } from "../../adapter/printer";
import type { Box2, LayoutPlate } from "./layout";

const CELL = 1;
const MAX_CELLS = 4_000_000;

export type Footprint = {
  /** A cell's side, in mm. */
  cell: number;
  x0: number;
  y0: number;
  cols: number;
  rows: number;
  /** Cells taken by what's printed or a no-print area, which spacing is measured from. */
  taken: Uint8Array;
  /** Cells something printed reaches into. */
  printed: Uint8Array;
  /** How far what's printed reaches within each taken cell, as minX minY maxX maxY from the cell's corner (so it
   *  keeps its precision far from the origin): a cell's edge is often only touched, which a test against whole cells
   *  would count as covered. */
  reach: Float32Array;
  /** Each cell's distance to the nearest taken one, in mm. */
  distance: Float32Array;
};

/** The cell takes in (x, y) as part of what's printed in it. */
function reachTo(f: Footprint, cell: number, ax: number, ay: number, bx = ax, by = ay) {
  const at = cell * 4;
  const r = f.reach;
  const [cx, cy] = [f.x0 + (cell % f.cols) * f.cell, f.y0 + Math.floor(cell / f.cols) * f.cell];
  const [x0, y0, x1, y1] = [ax - cx, ay - cy, bx - cx, by - cy];
  f.taken[cell] = 1;
  if (!f.printed[cell]) {
    f.printed[cell] = 1;
    [r[at], r[at + 1], r[at + 2], r[at + 3]] = [x0, y0, x1, y1];
    return;
  }
  if (x0 < r[at]) r[at] = x0;
  if (y0 < r[at + 1]) r[at + 1] = y0;
  if (x1 > r[at + 2]) r[at + 2] = x1;
  if (y1 > r[at + 3]) r[at + 3] = y1;
}

/** The part of a segment over the grid (Liang-Barsky), or null where it misses it. */
function clipped(
  f: Footprint,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): [number, number, number, number] | null {
  const [x1, y1] = [f.x0 + f.cols * f.cell, f.y0 + f.rows * f.cell];
  let [t0, t1] = [0, 1];
  const [dx, dy] = [bx - ax, by - ay];
  for (const [p, q] of [
    [-dx, ax - f.x0],
    [dx, x1 - ax],
    [-dy, ay - f.y0],
    [dy, y1 - ay],
  ]) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  return [ax + t0 * dx, ay + t0 * dy, ax + t1 * dx, ay + t1 * dy];
}

/** The cells a point is in, and those a segment passes through, sampled along it. */
function markSegment(f: Footprint, fromX: number, fromY: number, toX: number, toY: number) {
  const inside = clipped(f, fromX, fromY, toX, toY);
  if (!inside) return;
  const [ax, ay, bx, by] = inside;
  // An eighth of a cell apart, so what a cell records of an edge falls short of it by a sixteenth at most.
  const steps = Math.max(1, Math.ceil((Math.hypot(bx - ax, by - ay) / f.cell) * 8));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    mark(f, ax + (bx - ax) * t, ay + (by - ay) * t);
  }
}

function mark(f: Footprint, x: number, y: number) {
  const c = Math.floor((x - f.x0) / f.cell);
  const r = Math.floor((y - f.y0) / f.cell);
  if (c >= 0 && r >= 0 && c < f.cols && r < f.rows) reachTo(f, r * f.cols + c, x, y);
}

/** The bounds of a polygon's part within a rectangle (Sutherland-Hodgman), or null where none of it is. */
function clipBounds(points: number[], x0: number, y0: number, x1: number, y1: number): Box2 | null {
  let poly = points;
  for (const [axis, bound, above] of [
    [0, x0, true],
    [0, x1, false],
    [1, y0, true],
    [1, y1, false],
  ] as const) {
    const out: number[] = [];
    const n = poly.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [p, q] = [poly[2 * i + axis], poly[2 * j + axis]];
      const [pin, qin] = above ? [p >= bound, q >= bound] : [p <= bound, q <= bound];
      if (pin) out.push(poly[2 * i], poly[2 * i + 1]);
      if (pin !== qin) {
        const t = (bound - p) / (q - p);
        out.push(
          poly[2 * i] + t * (poly[2 * j] - poly[2 * i]),
          poly[2 * i + 1] + t * (poly[2 * j + 1] - poly[2 * i + 1]),
        );
      }
    }
    if (!out.length) return null;
    poly = out;
  }
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let i = 0; i < poly.length; i += 2) {
    box.minX = Math.min(box.minX, poly[i]);
    box.maxX = Math.max(box.maxX, poly[i]);
    box.minY = Math.min(box.minY, poly[i + 1]);
    box.maxY = Math.max(box.maxY, poly[i + 1]);
  }
  return box;
}

/** A triangle's cells: each it covers any of, with as much of each as it covers, clipped to the cell. A cell an edge
 *  crosses then has the triangle's inside too, not only the edge, where a corner or its middle is outside it. */
function markTriangle(f: Footprint, ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  // Edge-on from above (a wall's face), it's the lines it's seen as.
  if (Math.abs(area) < 1e-12) {
    markSegment(f, ax, ay, bx, by);
    markSegment(f, bx, by, cx, cy);
    markSegment(f, cx, cy, ax, ay);
    return;
  }
  const minC = Math.max(Math.floor((Math.min(ax, bx, cx) - f.x0) / f.cell), 0);
  const maxC = Math.min(Math.floor((Math.max(ax, bx, cx) - f.x0) / f.cell), f.cols - 1);
  const minR = Math.max(Math.floor((Math.min(ay, by, cy) - f.y0) / f.cell), 0);
  const maxR = Math.min(Math.floor((Math.max(ay, by, cy) - f.y0) / f.cell), f.rows - 1);
  const triangle = [ax, ay, bx, by, cx, cy];
  for (let r = minR; r <= maxR; r++)
    for (let c = minC; c <= maxC; c++) {
      const [x, y] = [f.x0 + c * f.cell, f.y0 + r * f.cell];
      const part = clipBounds(triangle, x, y, x + f.cell, y + f.cell);
      if (part) reachTo(f, r * f.cols + c, part.minX, part.minY, part.maxX, part.maxY);
    }
}

/** A triangle's part above the bed, as one or two triangles seen from above: below it, the slicer cuts it off, and a
 *  face on the bed itself (a sunk base's top) prints nothing either. */
function markAbove(f: Footprint, at: Float64Array, a: number, b: number, c: number) {
  const up = (z: number) => z > CUT;
  const [za, zb, zc] = [at[a + 2], at[b + 2], at[c + 2]];
  if (up(za) && up(zb) && up(zc)) {
    markTriangle(f, at[a], at[a + 1], at[b], at[b + 1], at[c], at[c + 1]);
    return;
  }
  if (!up(za) && !up(zb) && !up(zc)) return;
  // The corners above, and where each edge crossing the cut meets it.
  const kept: number[] = [];
  for (const [u, v] of [
    [a, b],
    [b, c],
    [c, a],
  ]) {
    const [zu, zv] = [at[u + 2] - CUT, at[v + 2] - CUT];
    if (zu > 0) kept.push(at[u], at[u + 1]);
    if (zu > 0 !== zv > 0) {
      const k = zu / (zu - zv);
      kept.push(at[u] + k * (at[v] - at[u]), at[u + 1] + k * (at[v + 1] - at[u + 1]));
    }
  }
  for (let i = 2; i + 3 < kept.length; i += 2)
    markTriangle(f, kept[0], kept[1], kept[i], kept[i + 1], kept[i + 2], kept[i + 3]);
}

// How far above the bed counts as printed: a face on the bed is the slicer's cut, not something it prints.
const CUT = 1e-4;

/** Two passes of a chamfer distance, in mm: exact along rows and columns, close enough on the diagonals. */
function measure(f: Footprint) {
  const { cols, rows, taken, distance } = f;
  const far = (cols + rows) * f.cell;
  for (let i = 0; i < taken.length; i++) distance[i] = taken[i] ? 0 : far;
  const diagonal = Math.SQRT2 * f.cell;
  const relax = (i: number, j: number, step: number) => {
    if (distance[j] + step < distance[i]) distance[i] = distance[j] + step;
  };
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (c > 0) relax(i, i - 1, f.cell);
      if (r > 0) {
        relax(i, i - cols, f.cell);
        if (c > 0) relax(i, i - cols - 1, diagonal);
        if (c < cols - 1) relax(i, i - cols + 1, diagonal);
      }
    }
  for (let r = rows - 1; r >= 0; r--)
    for (let c = cols - 1; c >= 0; c--) {
      const i = r * cols + c;
      if (c < cols - 1) relax(i, i + 1, f.cell);
      if (r < rows - 1) {
        relax(i, i + cols, f.cell);
        if (c < cols - 1) relax(i, i + cols + 1, diagonal);
        if (c > 0) relax(i, i + cols - 1, diagonal);
      }
    }
}

/** What the plate's objects and the bed's no-print areas cover of the bed. */
/** What the plate covers of the bed: `liftOf` says how far the slicer lowers each item (a merged group's together),
 *  as what that leaves below the bed is cut off and prints nothing. */
export function plateFootprint(
  plate: LayoutPlate,
  bed: BedBox,
  exclude: Box2[],
  liftOf: (item: LayoutPlate["items"][number]) => number = (item) => item.lift,
): Footprint {
  const [width, depth] = [bed.maxX - bed.minX, bed.maxY - bed.minY];
  // Cells as large as it takes for the whole bed to fit in MAX_CELLS of them, whole cells rounding up.
  // Rooted apart, so a bed past what a number holds as an area still gets cells of a size a number holds.
  let cell = Math.max(CELL, (Math.sqrt(width) * Math.sqrt(depth)) / Math.sqrt(MAX_CELLS));
  if (!Number.isFinite(cell)) cell = Number.MAX_VALUE;
  const fits = (size: number) => Math.ceil(width / size) * Math.ceil(depth / size) <= MAX_CELLS;
  while (!fits(cell) && Number.isFinite(cell)) cell *= 1.01;
  const cols = Math.max(1, Math.ceil(width / cell));
  const rows = Math.max(1, Math.ceil(depth / cell));
  const f: Footprint = {
    cell,
    x0: bed.minX,
    y0: bed.minY,
    cols,
    rows,
    taken: new Uint8Array(cols * rows),
    printed: new Uint8Array(cols * rows),
    reach: new Float32Array(cols * rows * 4),
    distance: new Float32Array(cols * rows),
  };
  const [ox, oy] = plate.origin;
  for (const item of plate.items) {
    const lowered = liftOf(item);
    const lift = Number.isFinite(lowered) ? lowered : 0;
    for (const { mesh, matrix: t } of item.parts) {
      const p = mesh.positions;
      // Each vertex where it prints: x and y on the plate, z above the bed once lowered.
      // In doubles until drawn: far from the origin, singles would round an object over the cells it's in.
      const at = new Float64Array(p.length);
      for (let i = 0; i < p.length; i += 3) {
        at[i] = p[i] * t[0] + p[i + 1] * t[3] + p[i + 2] * t[6] + t[9] - ox;
        at[i + 1] = p[i] * t[1] + p[i + 1] * t[4] + p[i + 2] * t[7] + t[10] - oy;
        at[i + 2] = p[i] * t[2] + p[i + 1] * t[5] + p[i + 2] * t[8] + t[11] - lift;
      }
      const tri = mesh.triangles;
      for (let k = 0; k < tri.length; k += 3) markAbove(f, at, tri[k] * 3, tri[k + 1] * 3, tri[k + 2] * 3);
    }
  }
  // Each area's cells, the area clipped to the grid first, so one larger than the bed costs no more than the bed.
  for (const area of exclude) {
    const minC = Math.max(Math.floor((area.minX - f.x0) / f.cell), 0);
    // The cells it reaches into: one it only ends at the edge of isn't.
    const maxC = Math.min(Math.ceil((area.maxX - f.x0) / f.cell) - 1, f.cols - 1);
    const minR = Math.max(Math.floor((area.minY - f.y0) / f.cell), 0);
    const maxR = Math.min(Math.ceil((area.maxY - f.y0) / f.cell) - 1, f.rows - 1);
    // An area off the grid clips to nothing, which fill would take from the array's end.
    if (minC > maxC || minR > maxR) continue;
    // Taken for spacing only: the areas are tested exactly where it matters, and two in one cell would read as all
    // of it.
    for (let r = minR; r <= maxR; r++) f.taken.fill(1, r * f.cols + minC, r * f.cols + maxC + 1);
  }
  measure(f);
  return f;
}

/** Whether what's printed reaches into the box, past its edges: each printed cell the box covers tested by how far
 *  its contents reach, and by `within` too where the box only bounds the shape tested. No-print areas aren't in it:
 *  they're tested exactly. */
export function meets(f: Footprint, box: Box2, within?: (reach: Box2) => boolean): boolean {
  if (!(box.maxX > box.minX && box.maxY > box.minY)) return false;
  const minC = Math.max(Math.floor((box.minX - f.x0) / f.cell), 0);
  const maxC = Math.min(Math.ceil((box.maxX - f.x0) / f.cell) - 1, f.cols - 1);
  const minR = Math.max(Math.floor((box.minY - f.y0) / f.cell), 0);
  const maxR = Math.min(Math.ceil((box.maxY - f.y0) / f.cell) - 1, f.rows - 1);
  const r = f.reach;
  for (let row = minR; row <= maxR; row++)
    for (let c = minC; c <= maxC; c++) {
      const cell = row * f.cols + c;
      if (!f.printed[cell]) continue;
      const at = cell * 4;
      const [cx, cy] = [f.x0 + c * f.cell, f.y0 + row * f.cell];
      const [minX, minY, maxX, maxY] = [box.minX - cx, box.minY - cy, box.maxX - cx, box.maxY - cy];
      if (!(r[at] < maxX && r[at + 2] > minX && r[at + 1] < maxY && r[at + 3] > minY)) continue;
      if (!within) return true;
      if (within({ minX: cx + r[at], minY: cy + r[at + 1], maxX: cx + r[at + 2], maxY: cy + r[at + 3] })) return true;
    }
  return false;
}

/** How far the box keeps from everything taken, in mm: 0 where it covers some of it. */
export function clearance(f: Footprint, box: Box2, enough = Infinity): number {
  const minC = Math.max(Math.floor((box.minX - f.x0) / f.cell), 0);
  const maxC = Math.min(Math.ceil((box.maxX - f.x0) / f.cell) - 1, f.cols - 1);
  const minR = Math.max(Math.floor((box.minY - f.y0) / f.cell), 0);
  const maxR = Math.min(Math.ceil((box.maxY - f.y0) / f.cell) - 1, f.rows - 1);
  let least = enough;
  for (let r = minR; r <= maxR; r++) {
    const row = r * f.cols;
    for (let c = minC; c <= maxC; c++) {
      const d = f.distance[row + c];
      if (d < least) {
        least = d;
        if (least === 0) return 0;
      }
    }
  }
  return least;
}

/** The convex hull of points given as x y pairs, counter-clockwise (Andrew's monotone chain). */
export function convexHull(xy: ArrayLike<number>): [number, number][] {
  const points: [number, number][] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) points.push([xy[i], xy[i + 1]]);
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (points.length < 3) return points;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of points) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (const p of points.toReversed()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Whether a counter-clockwise convex polygon and a box share any area: no axis of either separates them. The box's
 *  axes are its bounds; each hull edge separates them where all four corners are on or past its outer side. */
export function hullMeetsBox(hull: [number, number][], box: Box2): boolean {
  if (!hull.length) return false;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of hull) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (maxX <= box.minX || minX >= box.maxX || maxY <= box.minY || minY >= box.maxY) return false;
  const corners: [number, number][] = [
    [box.minX, box.minY],
    [box.maxX, box.minY],
    [box.maxX, box.maxY],
    [box.minX, box.maxY],
  ];
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i];
    const [bx, by] = hull[(i + 1) % hull.length];
    // Left of a counter-clockwise edge is inside; a corner on the edge only touches.
    if (corners.every(([x, y]) => (bx - ax) * (y - ay) - (by - ay) * (x - ax) <= 0)) return false;
  }
  return true;
}
