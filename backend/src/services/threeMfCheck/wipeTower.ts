// Where a plate's wipe tower goes. Bambu Studio puts it where the project says (`wipe_tower_x`/`wipe_tower_y`, its
// front-left corner, a value per plate), else at a default spot past the back of most beds, and refuses a plate whose
// tower prints into an object or off the bed. It sizes the tower from the project's settings
// (PartPlate::estimate_wipe_tower_size): a tower that fits as they size it is left where it is, and one placed here is
// sized larger, as MakerWorld's upload check builds a bigger one than the designer's slicer did.

import { processNameParts, type BedBox } from "../../adapter/printer";
import { asArray, firstValue, type Settings } from "../../adapter/settings";
import { clearance, meets, type Footprint } from "./footprint";
import type { Box2 } from "./layout";

/** A plate as its tower sees it: what's on the bed, in the plate's coordinates (mm), and what the tower is sized by. */
export type TowerPlate = {
  footprint: Footprint;
  /** The bed's no-print areas, which the whole tower keeps off, brim and all. */
  exclude?: Box2[];
  filaments: number;
  height: number;
};

/** What the slicer sizes a tower by, as the project sets it or by the slicer's defaults (PrintConfig.cpp). */
export type TowerSettings = {
  /** The most a filament primes per change, in mm³. */
  primeVolume: number;
  layerHeight: number;
  infillGap: number;
  ribWall: boolean;
  ribWidth: number;
  extraRibLength: number;
  /** A tower's width without rib walls. */
  width: number;
  /** Negative for the slicer's own, by the tower's height. */
  brim: number;
  /** In degrees, about the tower's corner. */
  rotation: number;
  /** Nozzles the printer has: with two, each filament on the plate takes a share. */
  nozzles: number;
  /** With two nozzles, the filament a change between them pushes through, in mm³ (filament_change_length). */
  changeVolume: number;
};

// Its least depth by the tower's height (WipeTower::min_depth_per_height).
const MIN_DEPTH_BY_HEIGHT: [number, number][] = [
  [5, 5],
  [100, 20],
  [250, 40],
  [350, 60],
];
// A tower placed here: sized at the finest layer the slicer offers and its default prime volume, if the project's are
// less, so it's larger than any profile's.
const PLACED_LAYER_HEIGHT = 0.08;
const PLACED_PRIME_VOLUME = 45;
// Room for line width and rounding at the bed's edge.
const SLACK = 2;
// Clearance from the objects that counts as enough; among spots with that much, the one nearest the slicer's own
// default (back of the bed, right of centre) is taken.
const CLEARANCE = 10;
const HOME: [number, number] = [0.644, 0.977];
const STEP = 2;

function minDepth(height: number): number {
  const [first] = MIN_DEPTH_BY_HEIGHT;
  if (height <= first[0]) return first[1];
  for (let i = 1; i < MIN_DEPTH_BY_HEIGHT.length; i++) {
    const [h0, d0] = MIN_DEPTH_BY_HEIGHT[i - 1];
    const [h1, d1] = MIN_DEPTH_BY_HEIGHT[i];
    if (height < h1) return d0 + ((height - h0) / (h1 - h0)) * (d1 - d0);
  }
  return MIN_DEPTH_BY_HEIGHT[MIN_DEPTH_BY_HEIGHT.length - 1][1];
}

function positive(value: unknown, fallback: number): number {
  const n = Number.parseFloat(String(firstValue(value) ?? ""));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
  const v = firstValue(value);
  if (v === undefined || v === null || v === "") return fallback;
  return !(v === "0" || v === 0 || v === false || v === "false");
}

/** The longest filament change length as a volume, over the thickest filament (1.75 mm without one). */
function changeVolumeOf(settings: Settings): number {
  const numbers = (value: unknown) =>
    asArray(value)
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
  const length = Math.max(0, ...numbers(settings.filament_change_length));
  const diameter = Math.max(...numbers(settings.filament_diameter), 0) || 1.75;
  return (length * Math.PI * diameter * diameter) / 4;
}

export function towerSettings(settings: Settings): TowerSettings {
  const volumes = asArray(settings.filament_prime_volume)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  const saving = firstValue(settings.prime_volume_mode) === "Saving";
  const processHeight = processNameParts(String(firstValue(settings.print_settings_id) ?? "")).height;
  const brim = Number.parseFloat(String(firstValue(settings.prime_tower_brim_width) ?? ""));
  const rotation = Number.parseFloat(String(firstValue(settings.wipe_tower_rotation_angle) ?? ""));
  return {
    primeVolume: saving ? 15 : volumes.length ? Math.max(...volumes) : 45,
    layerHeight: positive(settings.layer_height, processHeight ?? 0.2),
    infillGap: positive(settings.prime_tower_infill_gap, 150) / 100,
    ribWall: flag(settings.prime_tower_rib_wall, true),
    ribWidth: positive(settings.prime_tower_rib_width, 8),
    extraRibLength: Number(firstValue(settings.prime_tower_extra_rib_length)) || 0,
    width: positive(settings.prime_tower_width, 35),
    brim: Number.isFinite(brim) ? brim : 3,
    rotation: Number.isFinite(rotation) ? rotation : 0,
    nozzles: Math.max(asArray(settings.nozzle_diameter).length, 1),
    changeVolume: changeVolumeOf(settings),
  };
}

/** The brim the slicer gives the plate's tower: none at 0, and by the tower's height where it's negative
 *  (WipeTower::get_auto_brim_by_height). */
function brimOf(plate: TowerPlate, s: TowerSettings): number {
  if (s.brim >= 0) return s.brim;
  return plate.height < 100 ? (plate.height / 100) * 8 : 8;
}

/** The tower's width and depth, brim excluded. */
export function towerSize(plate: TowerPlate, s: TowerSettings): [number, number] {
  const changes = s.nozzles === 2 ? plate.filaments : plate.filaments - 1;
  // Two nozzles also push a change's worth through for every pair of filaments (PartPlate::estimate_wipe_tower_size).
  const volume =
    s.primeVolume * Math.max(changes, 1) + (s.nozzles === 2 ? s.changeVolume * Math.floor(plate.filaments / 2) : 0);
  if (s.ribWall) {
    const volumeDepth = Math.sqrt((volume / s.layerHeight) * s.infillGap);
    const depth = Math.max(volumeDepth, minDepth(plate.height));
    const side = Math.min(s.ribWidth, depth / 2) / Math.SQRT2 + Math.max(depth + s.extraRibLength, volumeDepth);
    return [side, side];
  }
  return [s.width, Math.max((volume / (s.layerHeight * s.width)) * s.infillGap, minDepth(plate.height))];
}

/** The settings a tower placed here is sized by. */
const placed = (s: TowerSettings): TowerSettings => ({
  ...s,
  layerHeight: Math.min(s.layerHeight, PLACED_LAYER_HEIGHT),
  primeVolume: Math.max(s.primeVolume, PLACED_PRIME_VOLUME),
});

type Point = [number, number];

/** The cosine and sine of a turn by `degrees`, exact for a quarter turn: Math.cos(Math.PI / 2) isn't quite 0, which
 *  would put a tower that just fits off the bed. */
function turn(degrees: number): Point {
  const quarter = ((degrees % 360) + 360) % 360;
  if (quarter % 90 === 0)
    return (
      [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ] as Point[]
    )[quarter / 90];
  const angle = (degrees * Math.PI) / 180;
  return [Math.cos(angle), Math.sin(angle)];
}

/** The plate's tower's corners with its corner at (x, y), its brim included and `inset` in from each side, turned as
 *  the slicer turns it (`wipe_tower_rotation_angle`, in degrees about that corner). */
function towerCorners(plate: TowerPlate, s: TowerSettings, x: number, y: number, inset = 0): Point[] {
  const [width, depth] = towerSize(plate, s);
  const brim = brimOf(plate, s);
  const [lo, right, back] = [inset - brim, width + brim - inset, depth + brim - inset];
  const [cos, sin] = turn(s.rotation);
  return (
    [
      [lo, lo],
      [right, lo],
      [right, back],
      [lo, back],
    ] as Point[]
  ).map(([cx, cy]) => [x + cx * cos - cy * sin, y + cx * sin + cy * cos]);
}

/** What the plate's tower covers with its corner at (x, y), its brim included: the box around it, turned. */
export function towerFootprint(plate: TowerPlate, s: TowerSettings, x: number, y: number): Box2 {
  const turned = towerCorners(plate, s, x, y);
  return {
    minX: Math.min(...turned.map(([px]) => px)),
    minY: Math.min(...turned.map(([, py]) => py)),
    maxX: Math.max(...turned.map(([px]) => px)),
    maxY: Math.max(...turned.map(([, py]) => py)),
  };
}

/** Whether a box and a convex polygon share area: not where some axis, the box's or a side's normal, has them apart. */
function boxMeetsPolygon(box: Box2, polygon: Point[]): boolean {
  const corners: Point[] = [
    [box.minX, box.minY],
    [box.maxX, box.minY],
    [box.maxX, box.maxY],
    [box.minX, box.maxY],
  ];
  const normals = polygon.map(([px, py], i): Point => {
    const [qx, qy] = polygon[(i + 1) % polygon.length];
    return [qy - py, px - qx];
  });
  return ([[1, 0], [0, 1], ...normals] as Point[]).every(([ax, ay]) => {
    const along = (points: Point[]) => points.map(([px, py]) => px * ax + py * ay);
    const [a, b] = [along(corners), along(polygon)];
    return Math.max(...a) > Math.min(...b) && Math.max(...b) > Math.min(...a);
  });
}

// How far a tower may reach into what's printed and still be clear: the slicer only refuses lines that cross, and a
// tower's outer line and an object's are each half a line width in from their edges.
const TOUCH = 0.4;
// The most corners the search tries along each side of the bed.
const MAX_STEPS = 400;

/** Whether a tower with its corner at (x, y), sized by `s`, stays on the bed and off everything on the plate. */
export function towerClear(plate: TowerPlate, bed: BedBox, s: TowerSettings, x: number, y: number): boolean {
  const tower = towerFootprint(plate, s, x, y);
  const onBed = tower.minX >= bed.minX && tower.minY >= bed.minY && tower.maxX <= bed.maxX && tower.maxY <= bed.maxY;
  // The no-print areas against the whole tower: they're exact, where the objects' cells are larger than the objects.
  const offAreas = (plate.exclude ?? []).every(
    (area) => tower.maxX <= area.minX || tower.minX >= area.maxX || tower.maxY <= area.minY || tower.minY >= area.maxY,
  );
  const inner = {
    minX: tower.minX + TOUCH,
    minY: tower.minY + TOUCH,
    maxX: tower.maxX - TOUCH,
    maxY: tower.maxY - TOUCH,
  };
  // By how far what's printed reaches within each cell, not by whole cells, which a tower's edge only touches; a
  // turned tower by its own shape, not the box around it, whose corners it leaves bare.
  const [cos, sin] = turn(s.rotation);
  const shape = cos !== 0 && sin !== 0 ? towerCorners(plate, s, x, y, TOUCH) : null;
  return (
    onBed && offAreas && !meets(plate.footprint, inner, shape ? (reach) => boxMeetsPolygon(reach, shape) : undefined)
  );
}

/** A coordinate as the project keeps it, to a thousandth: a spot is tested as it will be written. */
const kept = (n: number) => Math.round(n * 1000) / 1000;

/** Corners to try from lo to hi, both included: counted, not stepped through, so far from the origin, where a step
 *  can be lost to rounding, there are still at most MAX_STEPS. */
function steps(lo: number, hi: number): number[] {
  const [from, to] = within(lo, hi);
  if (!(to >= from)) return [];
  if (!(to > from)) return [from];
  const count = Math.min(Math.ceil((to - from) / STEP), MAX_STEPS);
  return Array.from({ length: count + 1 }, (_, i) =>
    i === count ? to : Math.min(Math.max(kept(from + ((to - from) * i) / count), from), to),
  );
}

/** The thousandths inside lo to hi: lo rounded up and hi down, so every corner tried is one that can be written. */
const within = (lo: number, hi: number): [number, number] => [
  Math.ceil(lo * 1000 - 1e-6) / 1000,
  Math.floor(hi * 1000 + 1e-6) / 1000,
];

/** Corners that put the tower's edge on a no-print area's, or as towerClear tests it on a cell's, for a gap narrower
 *  than a step: at most MAX_STEPS of them along an axis, within lo to hi. */
function edgeSteps(
  f: Footprint,
  areas: Box2[],
  axis: 0 | 1,
  lo: number,
  hi: number,
  near: number,
  far: number,
): number[] {
  const [origin, cells] = axis ? [f.y0, f.rows] : [f.x0, f.cols];
  const [from, to] = within(lo, hi);
  const out = new Set<number>();
  const add = (at: number) => {
    const v = kept(at);
    if (v >= from && v <= to) out.add(v);
  };
  // Right against each no-print area, which is tested exactly, on either side.
  for (const area of areas) {
    if (out.size >= MAX_STEPS) break;
    const [min, max] = axis ? [area.minY, area.maxY] : [area.minX, area.maxX];
    // Rounded into the gap: a corner at an area's far edge up, one whose far side meets an area's near edge down.
    for (const at of [Math.ceil((max - near) * 1000 - 1e-6) / 1000, Math.floor((min - far) * 1000 + 1e-6) / 1000])
      if (at >= from && at <= to) out.add(at);
  }
  for (let k = 0; k <= cells && out.size < MAX_STEPS; k++) {
    const edge = origin + k * f.cell;
    for (const at of [edge - near - TOUCH, edge + TOUCH - far]) add(at);
  }
  return [...out];
}

/** The corner of a tower sized by `s` where it keeps furthest from the plate's objects, up to CLEARANCE, and nearest
 *  the slicer's own default among those, `slack` in from the bed's edges. `clearOnly` takes only corners towerClear
 *  passes; `edges` tries corners on the cells' edges as well as the steps. */
function bestSpot(plate: TowerPlate, bed: BedBox, s: TowerSettings, slack = SLACK, clearOnly = false, edges = false) {
  const reach = towerFootprint(plate, s, 0, 0);
  const lo: [number, number] = [bed.minX - reach.minX + slack, bed.minY - reach.minY + slack];
  const hi: [number, number] = [
    Math.max(bed.maxX - reach.maxX - slack, lo[0]),
    Math.max(bed.maxY - reach.maxY - slack, lo[1]),
  ];
  const home = [0, 1].map((axis) => {
    const [min, max] = axis ? [bed.minY, bed.maxY] : [bed.minX, bed.maxX];
    return Math.min(Math.max(min + HOME[axis] * (max - min), lo[axis]), hi[axis]);
  });
  const xs = steps(lo[0], hi[0]);
  const ys = steps(lo[1], hi[1]);
  const spots: [number, number][] = xs.flatMap((x) => ys.map((y): [number, number] => [x, y]));
  if (edges) {
    const f = plate.footprint;
    const areas = plate.exclude ?? [];
    const edgeXs = edgeSteps(f, areas, 0, lo[0], hi[0], reach.minX, reach.maxX);
    const edgeYs = edgeSteps(f, areas, 1, lo[1], hi[1], reach.minY, reach.maxY);
    for (const x of edgeXs) for (const y of [...ys, ...edgeYs]) spots.push([x, y]);
    for (const y of edgeYs) for (const x of xs) spots.push([x, y]);
  }
  let best: [number, number] | null = clearOnly ? null : [kept(home[0]), kept(home[1])];
  let bestScore = -Infinity;
  let bestDistance = Infinity;
  for (const [x, y] of spots) {
    // Ranked by the whole tower's clearance, a spot can come first and still not be clear by towerClear's test.
    if (clearOnly && !towerClear(plate, bed, s, x, y)) continue;
    const tower = towerFootprint(plate, s, x, y);
    const score = clearance(plate.footprint, tower, CLEARANCE);
    const distance = Math.hypot(x - home[0], y - home[1]);
    if (score > bestScore + 1e-9 || (score > bestScore - 1e-9 && distance < bestDistance)) {
      best = [x, y];
      bestScore = score;
      bestDistance = distance;
    }
  }
  return best;
}

/** Where to put the plate's tower: sized larger than the project's settings size it where one that large fits,
 *  else as they size it. `clear` is false where neither fits anywhere on the plate. */
export function placeTower(
  plate: TowerPlate,
  bed: BedBox,
  s: TowerSettings,
): { spot: [number, number]; clear: boolean } {
  // Each size kept SLACK in from the bed's edges first, then right up to them, where a bed has no more room; the
  // best of the clear spots each time.
  for (const sizing of [placed(s), s]) {
    for (const slack of [SLACK, 0]) {
      const spot = bestSpot(plate, bed, sizing, slack, true);
      if (spot) return { spot, clear: true };
    }
    // Last, a gap narrower than the steps: corners lined up with the edges of what's taken.
    const spot = bestSpot(plate, bed, sizing, 0, true, true);
    if (spot) return { spot, clear: true };
  }
  return { spot: bestSpot(plate, bed, s) ?? [bed.minX, bed.minY], clear: false };
}
