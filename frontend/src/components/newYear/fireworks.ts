// The New Year greeting's fireworks, drawn on a canvas: shells that burst, and a year whose sparks stay where its
// digits are. Colours are the illustration's own, the same in both themes, as the night behind them is.

const COLORS = ["#ffc300", "#ff3d8b", "#00b4ff", "#3ddc5b", "#ff8c00", "#b28cff"];
const KINDS = ["peony", "peony", "ring", "willow", "mark"] as const;
type Kind = (typeof KINDS)[number];

const TAU = Math.PI * 2;
const DRAG = 2.3;

type Spark = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  color: string;
  gravity: number;
  width: number;
  trail: number;
};
type Rocket = { x: number; y: number; toX: number; toY: number; t: number; seconds: number; onTop: () => void };
type Dot = {
  fromX: number;
  fromY: number;
  x: number;
  y: number;
  litAt: number;
  phase: number;
  r: number;
  color: string;
};

const pick = <T>(all: readonly T[]): T => all[Math.floor(Math.random() * all.length)];
const between = (from: number, to: number) => from + Math.random() * (to - from);

export class Fireworks {
  width = 0;
  height = 0;
  private readonly context: CanvasRenderingContext2D | null;
  private sparks: Spark[] = [];
  private rockets: Rocket[] = [];
  private dots: Dot[] = [];
  private flash: { x: number; y: number; r: number; color: string; alpha: number } | null = null;
  private frame = 0;
  private readonly timers = new Set<number>();
  private last = performance.now();

  /** `still`: for reduced motion, only the year, in place and unmoving. */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly still: boolean,
  ) {
    this.context = canvas.getContext("2d");
    this.fit();
    if (!still) this.frame = requestAnimationFrame(this.tick);
  }

  stop() {
    cancelAnimationFrame(this.frame);
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers.clear();
  }

  /** Takes the canvas's size on the page as it is now. */
  fit() {
    const scale = Math.min(2, window.devicePixelRatio || 1);
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    this.canvas.width = this.width * scale;
    this.canvas.height = this.height * scale;
    this.context?.setTransform(scale, 0, 0, scale, 0, 0);
  }

  after(ms: number, run: () => void) {
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
  }

  /** Sends a shell up from `x`, `y`, which bursts at the top. */
  launch(x: number, y: number, toX: number, toY: number, radius: number) {
    this.rocket(x, y, toX, toY, () => this.burst(toX, toY, radius));
  }

  /** Writes `year` across the sky, a shell a digit; `atOnce` puts it there without, as after a resize. */
  writeYear(year: number, { centreY, digitHeight, atOnce }: { centreY: number; digitHeight: number; atOnce: boolean }) {
    this.dots = [];
    const digits = digitDots(String(year), digitHeight);
    const total = digits.reduce((sum, digit) => sum + digit.width, 0);
    let left = (this.width - total) / 2;
    digits.forEach((digit, i) => {
      const x = left;
      const middle = x + digit.width / 2;
      left += digit.width;
      const light = () => {
        const litAt = atOnce || this.still ? -Infinity : performance.now() / 1000;
        for (const [dx, dy] of digit.dots) {
          const down = dy / digitHeight;
          this.dots.push({
            fromX: middle,
            fromY: centreY,
            x: x + dx,
            y: centreY - digitHeight / 2 + dy,
            litAt,
            phase: Math.random() * TAU,
            r: digit.step * 0.36,
            color: down < 0.33 ? "#fff3c4" : down < 0.66 ? "#ffd23f" : "#ff9a3d",
          });
        }
      };
      if (atOnce || this.still) light();
      else
        this.after(i * 330, () =>
          this.rocket(middle + (1.5 - i) * 24, this.height - 30, middle, centreY, () => {
            light();
            this.burst(middle, centreY, digitHeight * 0.75, "peony", COLORS[i % COLORS.length]);
          }),
        );
    });
    if (this.still) this.draw(0, 0);
  }

  private rocket(x: number, y: number, toX: number, toY: number, onTop: () => void) {
    this.rockets.push({ x, y, toX, toY, t: 0, seconds: between(0.62, 0.82), onTop });
  }

  private burst(x: number, y: number, radius: number, kind: Kind = pick(KINDS), color = pick(COLORS)) {
    const speed = radius * DRAG;
    const add = (vx: number, vy: number, own: Partial<Spark> = {}) =>
      this.sparks.push({
        x,
        y,
        vx: vx * speed,
        vy: vy * speed,
        age: 0,
        life: between(1.5, 2),
        color,
        gravity: 46,
        width: 2,
        trail: 0.07,
        ...own,
      });
    if (kind === "mark") {
      // The Thingport mark: its hexagon, and the edges that meet in the middle.
      const corners = Array.from({ length: 6 }, (_, i) => [Math.sin((i * TAU) / 6), -Math.cos((i * TAU) / 6)]);
      corners.forEach(([cx, cy], i) => {
        const [nx, ny] = corners[(i + 1) % 6];
        for (let j = 0; j < 9; j++) add(cx + ((nx - cx) * j) / 9, cy + ((ny - cy) * j) / 9, { life: 1.9 });
        if (i % 2 === 0) return;
        for (let j = 1; j < 7; j++) add((cx * j) / 8, (cy * j) / 8, { life: 1.9, color: "#3ddc5b" });
      });
    } else if (kind === "ring") {
      for (let i = 0; i < 46; i++) add(Math.cos((i / 46) * TAU), Math.sin((i / 46) * TAU) * 0.5);
      for (let i = 0; i < 26; i++) {
        const angle = Math.random() * TAU;
        const reach = Math.random() * 0.45;
        add(Math.cos(angle) * reach, Math.sin(angle) * reach, { color: "#fff" });
      }
    } else {
      const willow = kind === "willow";
      for (let i = 0; i < (willow ? 70 : 92); i++) {
        const angle = Math.random() * TAU;
        const reach = Math.sqrt(Math.random()) * 0.5 + (i % 3 ? 0.5 : 0.28);
        add(
          Math.cos(angle) * reach,
          Math.sin(angle) * reach,
          willow ? { color: "#ffc94d", life: 2.5, gravity: 80, width: 1.6, trail: 0.13 } : {},
        );
      }
    }
    this.flash = { x, y, r: radius * 2.2, color, alpha: 0.34 };
  }

  private readonly tick = (now: number) => {
    // A frame late, as after the tab was away, moves no further than one on time.
    const seconds = Math.min(0.04, (now - this.last) / 1000);
    this.last = now;
    this.draw(seconds, now / 1000);
    this.frame = requestAnimationFrame(this.tick);
  };

  private draw(seconds: number, now: number) {
    const g = this.context;
    if (!g) return;
    g.clearRect(0, 0, this.width, this.height);
    g.lineCap = "round";
    if (this.flash) {
      const { x, y, r, color, alpha } = this.flash;
      const glow = g.createRadialGradient(x, y, 0, x, y, r);
      glow.addColorStop(0, color);
      glow.addColorStop(1, "transparent");
      g.globalAlpha = alpha;
      g.fillStyle = glow;
      g.fillRect(x - r, y - r, r * 2, r * 2);
      this.flash.alpha -= seconds * 0.5;
      if (this.flash.alpha <= 0) this.flash = null;
    }
    g.globalCompositeOperation = "lighter";
    this.drawRockets(g, seconds);
    this.drawSparks(g, seconds);
    g.globalCompositeOperation = "source-over";
    for (const dot of this.dots) {
      const out = 1 - Math.exp(-4.6 * (now - dot.litAt));
      const settled = this.still || dot.litAt === -Infinity ? 1 : out;
      g.globalAlpha = this.still ? 1 : 0.72 + 0.28 * Math.sin(now * 4 + dot.phase);
      g.fillStyle = dot.color;
      g.beginPath();
      g.arc(
        dot.fromX + (dot.x - dot.fromX) * settled,
        dot.fromY + (dot.y - dot.fromY) * settled + (this.still ? 0 : Math.sin(now * 1.3 + dot.phase) * 0.5),
        dot.r,
        0,
        TAU,
      );
      g.fill();
    }
    g.globalAlpha = 1;
  }

  private drawRockets(g: CanvasRenderingContext2D, seconds: number) {
    const arrived: Rocket[] = [];
    this.rockets = this.rockets.filter((rocket) => {
      rocket.t += seconds / rocket.seconds;
      const up = 1 - (1 - Math.min(1, rocket.t)) ** 2;
      const x = rocket.x + (rocket.toX - rocket.x) * up;
      const y = rocket.y + (rocket.toY - rocket.y) * up;
      this.sparks.push({
        x,
        y,
        vx: between(-13, 13),
        vy: between(30, 70),
        age: 0,
        life: 0.45,
        color: "#ffc94d",
        gravity: 20,
        width: 1.4,
        trail: 0.07,
      });
      g.globalAlpha = 1;
      g.fillStyle = "#fff";
      g.beginPath();
      g.arc(x, y, 2.4, 0, TAU);
      g.fill();
      if (rocket.t < 1) return true;
      arrived.push(rocket);
      return false;
    });
    for (const rocket of arrived) rocket.onTop();
  }

  private drawSparks(g: CanvasRenderingContext2D, seconds: number) {
    const slowed = Math.exp(-DRAG * seconds);
    for (const spark of this.sparks) {
      spark.age += seconds;
      spark.vx *= slowed;
      spark.vy = spark.vy * slowed + spark.gravity * seconds;
      spark.x += spark.vx * seconds;
      spark.y += spark.vy * seconds;
      const spent = spark.age / spark.life;
      if (spent >= 1) continue;
      g.globalAlpha = (1 - spent * spent) * (spent > 0.55 ? between(0.45, 1) : 1);
      g.strokeStyle = spark.age < 0.12 ? "#fff" : spark.color;
      g.lineWidth = spark.width;
      g.beginPath();
      g.moveTo(spark.x, spark.y);
      g.lineTo(spark.x - spark.vx * spark.trail, spark.y - spark.vy * spark.trail);
      g.stroke();
    }
    this.sparks = this.sparks.filter((spark) => spark.age < spark.life && spark.y < this.height + 40);
  }
}

type Digit = { width: number; step: number; dots: [number, number][] };

/** Each digit as dots on a grid, `height` tall, from the display font (loaded by now). */
function digitDots(text: string, height: number): Digit[] {
  const canvas = document.createElement("canvas");
  const measure = canvas.getContext("2d");
  if (!measure || height < 1) return [];
  const font = (size: number) => `700 ${size}px "Thingport", sans-serif`;
  measure.font = font(height);
  // The size at which the digits themselves, not the line they're on, are `height` tall.
  const size = (height * height) / (measure.measureText(text).actualBoundingBoxAscent || height);
  const gap = size * 0.05;
  const step = Math.max(2.6, height / 31);
  measure.font = font(size);
  const widths = [...text].map((char) => measure.measureText(char).width + gap);
  return [...text].map((char, i) => {
    canvas.width = Math.ceil(widths[i]) + 4;
    canvas.height = Math.ceil(height) + 8;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    const dots: [number, number][] = [];
    if (g) {
      g.font = font(size);
      g.fillText(char, gap / 2, height + 2);
      const { data, width: across } = g.getImageData(0, 0, canvas.width, canvas.height);
      for (let y = 1; y < canvas.height; y += step)
        for (let x = 1; x < canvas.width; x += step)
          if (data[(Math.floor(y) * across + Math.floor(x)) * 4 + 3] > 110) dots.push([x, y]);
    }
    return { width: widths[i], step, dots };
  });
}

/** The sky inside the window: the year, then a shell now and then. Returns what stops it. */
export function startSky(canvas: HTMLCanvasElement, year: number, still: boolean): () => void {
  const show = new Fireworks(canvas, still);
  const write = (atOnce: boolean) =>
    show.writeYear(year, {
      centreY: show.height * 0.385,
      digitHeight: Math.min(show.height * 0.44, show.width * 0.215),
      atOnce,
    });
  let written = false;
  let stopped = false;
  void document.fonts
    .load('700 40px "Thingport"')
    .catch(() => undefined)
    .then(() => {
      if (stopped) return;
      written = true;
      write(false);
    });
  const shell = () => {
    if (!document.hidden) {
      const x = show.width * between(0.08, 0.92);
      show.launch(
        show.width / 2 + (x - show.width / 2) * 0.8,
        show.height - 20,
        x,
        show.height * between(0.1, 0.42),
        between(46, 80),
      );
    }
    show.after(between(900, 1800), shell);
  };
  if (!still) show.after(2400, shell);
  const resized = new ResizeObserver(() => {
    if (canvas.clientWidth === show.width && canvas.clientHeight === show.height) return;
    show.fit();
    if (written) write(true);
  });
  resized.observe(canvas);
  return () => {
    stopped = true;
    resized.disconnect();
    show.stop();
  };
}

/** The shells behind the window: a salvo to either side of it, then one now and then. Returns what stops it. */
export function startBackdrop(canvas: HTMLCanvasElement): () => void {
  const show = new Fireworks(canvas, false);
  let sent = 0;
  const shell = () => {
    if (!document.hidden) {
      const { width, height } = show;
      const x = width < 800 ? width * Math.random() : width * (sent % 2 ? between(0.03, 0.16) : between(0.84, 0.97));
      show.launch(x, height, x, height * between(0.1, 0.55), between(90, 140));
      sent += 1;
    }
    show.after(sent < 9 ? 420 : 1500, shell);
  };
  show.after(1500, shell);
  const resized = new ResizeObserver(() => show.fit());
  resized.observe(canvas);
  return () => {
    resized.disconnect();
    show.stop();
  };
}
