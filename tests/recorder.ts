import type { Point } from "../src/core/grid";

// Spec 3 and 6.1: a recording 2D context for the unit tests of the sprites. It stands in for a
// CanvasRenderingContext2D, follows its transform (translate, scale, rotate, transform,
// setTransform, resetTransform, save and restore) and records every filled shape in the
// order it is filled, in canvas pixels:
//
// - a rectangle (`rect`, `fillRect`, or `roundRect` with one radius for every corner) drawn
//   with no rotation is a `rect`, with its radius (0 for a plain rectangle);
// - a polygon (`moveTo` and `lineTo`), and a rectangle drawn turned, is a `poly`, its corners
//   in order;
// - a full circle (`arc`, or `ellipse` with equal radii, over a whole turn, on its own in its
//   sub-path or after a `moveTo` to its centre or its starting point) drawn with a uniform
//   scale is a `circle`, its centre and radius. (A rounded square whose radius is half its
//   side is a circle too: see sameShape.)
//
// A fill of a path with several sub-paths records one shape for each, in order. Anything that
// is not a flat fill of such a shape is listed in `problems`: a stroke, text, an image, a
// curve that is not such a circle (`arc`, `arcTo`, `ellipse`, `bezierCurveTo`,
// `quadraticCurveTo`), a gradient or
// pattern, a fill style that is not a colour, a global alpha other than 1, a shadow or a
// filter, clearing pixels, and any other method the context does not know. A recording
// context never throws, so code that draws other things (walls, nests, shots) can be
// recorded too; its tests then look only at the shapes they need.

export type Shape =
  | {
      readonly kind: "rect";
      readonly colour: string;
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly r: number;
    }
  | {
      readonly kind: "poly";
      readonly colour: string;
      readonly points: readonly Point[];
    }
  | {
      readonly kind: "circle";
      readonly colour: string;
      readonly x: number;
      readonly y: number;
      readonly r: number;
    };

export interface Recording {
  readonly ctx: CanvasRenderingContext2D;
  readonly shapes: Shape[];
  readonly problems: string[];
}

type Matrix = readonly [
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const TINY = 1e-9;

interface Style {
  matrix: Matrix;
  fillStyle: unknown;
  strokeStyle: unknown;
  globalAlpha: number;
  shadowBlur: number;
  shadowColor: string;
  shadowOffsetX: number;
  shadowOffsetY: number;
  filter: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  globalCompositeOperation: string;
  imageSmoothingEnabled: boolean;
}

type SubPath =
  | {
      kind: "rect";
      corners: Point[];
      rect: { x: number; y: number; w: number; h: number; r: number } | null;
    }
  | { kind: "poly"; points: Point[]; curved: boolean; closed: boolean }
  | { kind: "circle"; x: number; y: number; r: number };

function multiply(m: Matrix, n: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const [a2, b2, c2, d2, e2, f2] = n;
  return [
    a * a2 + c * b2,
    b * a2 + d * b2,
    a * c2 + c * d2,
    b * c2 + d * d2,
    a * e2 + c * f2 + e,
    b * e2 + d * f2 + f,
  ];
}

function apply(m: Matrix, x: number, y: number): Point {
  const [a, b, c, d, e, f] = m;
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

// A CSS colour as lower-case #rrggbb when it is one of the forms #rgb, #rrggbb or
// rgb(r, g, b); anything else as given.
export function normalColour(colour: string): string {
  const s = colour.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${[...s.slice(1)].map((ch) => ch + ch).join("")}`;
  }
  const rgb =
    /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*1(?:\.0*)?\s*)?\)$/.exec(
      s,
    );
  if (rgb) {
    return `#${rgb
      .slice(1, 4)
      .map((v) => Number(v).toString(16).padStart(2, "0"))
      .join("")}`;
  }
  return s;
}

function single(radii: unknown): number | undefined {
  if (radii === undefined) return 0;
  if (typeof radii === "number") return radii;
  if (Array.isArray(radii)) {
    const values = radii.map(single);
    if (values.length === 0) return 0;
    if (values.some((v) => v === undefined || v !== values[0])) {
      return undefined;
    }
    return values[0];
  }
  if (typeof radii === "object" && radii !== null) {
    const { x, y } = radii as { x?: number; y?: number };
    return x === (y ?? x) ? (x ?? 0) : undefined;
  }
  return undefined;
}

export function recordingContext(): Recording {
  const shapes: Shape[] = [];
  const problems: string[] = [];
  let style: Style = {
    matrix: IDENTITY,
    fillStyle: "#000000",
    strokeStyle: "#000000",
    globalAlpha: 1,
    shadowBlur: 0,
    shadowColor: "rgba(0, 0, 0, 0)",
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    globalCompositeOperation: "source-over",
    imageSmoothingEnabled: true,
  };
  const stack: Style[] = [];
  let path: SubPath[] = [];

  const current = (): Extract<SubPath, { kind: "poly" }> | undefined => {
    const last = path.at(-1);
    return last?.kind === "poly" && !last.closed ? last : undefined;
  };

  const rectPath = (
    x: number,
    y: number,
    w: number,
    h: number,
    r: number | undefined,
    what: string,
  ): SubPath => {
    const m = style.matrix;
    const corners = [
      apply(m, x, y),
      apply(m, x + w, y),
      apply(m, x + w, y + h),
      apply(m, x, y + h),
    ];
    const [a, b, c, d] = m;
    if (r === undefined) {
      problems.push(`${what} with different radii`);
      return { kind: "rect", corners, rect: null };
    }
    const upright = Math.abs(b) < TINY && Math.abs(c) < TINY;
    const uniform = Math.abs(Math.abs(a) - Math.abs(d)) < TINY;
    if (!upright || (r !== 0 && !uniform)) {
      if (r !== 0)
        problems.push(`${what} with rounded corners turned or stretched`);
      return { kind: "rect", corners, rect: null };
    }
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return {
      kind: "rect",
      corners,
      rect: {
        x: left,
        y: top,
        w: Math.max(...xs) - left,
        h: Math.max(...ys) - top,
        r: Math.abs(a) * r,
      },
    };
  };

  const flat = (what: string): string | undefined => {
    const reasons: string[] = [];
    if (typeof style.fillStyle !== "string") {
      reasons.push("a fill style that is not a colour");
    }
    if (style.globalAlpha !== 1)
      reasons.push(`global alpha ${style.globalAlpha}`);
    if (
      style.shadowBlur !== 0 ||
      style.shadowOffsetX !== 0 ||
      style.shadowOffsetY !== 0
    ) {
      const transparent =
        /^(transparent|rgba\(.*,\s*0(\.0*)?\s*\)|#[0-9a-f]{6}00)$/i;
      if (!transparent.test(style.shadowColor.trim())) {
        reasons.push("a shadow");
      }
    }
    if (style.filter !== "none" && style.filter !== "") {
      reasons.push(`filter ${style.filter}`);
    }
    if (reasons.length > 0) {
      problems.push(`${what} with ${reasons.join(", ")}`);
    }
    return typeof style.fillStyle === "string"
      ? normalColour(style.fillStyle)
      : undefined;
  };

  const record = (sub: SubPath, colour: string): void => {
    if (sub.kind === "circle") {
      shapes.push({ kind: "circle", colour, x: sub.x, y: sub.y, r: sub.r });
      return;
    }
    if (sub.kind === "rect") {
      if (sub.rect !== null) {
        shapes.push({ kind: "rect", colour, ...sub.rect });
      } else {
        shapes.push({ kind: "poly", colour, points: sub.corners });
      }
      return;
    }
    if (sub.curved) problems.push("a filled curve");
    const points = [...sub.points];
    const [first] = points;
    const last = points.at(-1);
    if (
      points.length > 1 &&
      first !== undefined &&
      last !== undefined &&
      Math.abs(first.x - last.x) < TINY &&
      Math.abs(first.y - last.y) < TINY
    ) {
      points.pop();
    }
    if (points.length < 3) return;
    shapes.push({ kind: "poly", colour, points });
  };

  const gradient = (what: string) => {
    problems.push(what);
    return { addColorStop: () => undefined };
  };

  const methods: Record<string, (...args: never[]) => unknown> = {
    save() {
      stack.push({ ...style });
    },
    restore() {
      const top = stack.pop();
      if (top !== undefined) style = top;
    },
    translate(tx: number, ty: number) {
      style.matrix = multiply(style.matrix, [1, 0, 0, 1, tx, ty]);
    },
    scale(sx: number, sy: number) {
      style.matrix = multiply(style.matrix, [sx, 0, 0, sy, 0, 0]);
    },
    rotate(angle: number) {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      style.matrix = multiply(style.matrix, [cos, sin, -sin, cos, 0, 0]);
    },
    transform(
      a: number,
      b: number,
      c: number,
      d: number,
      e: number,
      f: number,
    ) {
      style.matrix = multiply(style.matrix, [a, b, c, d, e, f]);
    },
    setTransform(...args: unknown[]) {
      if (args.length === 0) {
        style.matrix = IDENTITY;
      } else if (args.length >= 6) {
        style.matrix = args.slice(0, 6).map(Number) as unknown as Matrix;
      } else {
        const m = args[0] as Partial<
          Record<"a" | "b" | "c" | "d" | "e" | "f", number>
        >;
        style.matrix = [
          m.a ?? 1,
          m.b ?? 0,
          m.c ?? 0,
          m.d ?? 1,
          m.e ?? 0,
          m.f ?? 0,
        ];
      }
    },
    resetTransform() {
      style.matrix = IDENTITY;
    },
    getTransform() {
      const [a, b, c, d, e, f] = style.matrix;
      return { a, b, c, d, e, f, is2D: true, isIdentity: false };
    },
    beginPath() {
      path = [];
    },
    moveTo(x: number, y: number) {
      path.push({
        kind: "poly",
        points: [apply(style.matrix, x, y)],
        curved: false,
        closed: false,
      });
    },
    lineTo(x: number, y: number) {
      const sub = current();
      const p = apply(style.matrix, x, y);
      if (sub === undefined) {
        const last = path.at(-1);
        const start =
          last?.kind === "poly" && last.points[0] !== undefined
            ? [last.points[0]]
            : [];
        path.push({
          kind: "poly",
          points: [...start, p],
          curved: false,
          closed: false,
        });
      } else {
        sub.points.push(p);
      }
    },
    closePath() {
      const sub = current();
      if (sub !== undefined) sub.closed = true;
    },
    rect(x: number, y: number, w: number, h: number) {
      path.push(rectPath(x, y, w, h, 0, "rect"));
    },
    roundRect(x: number, y: number, w: number, h: number, radii?: unknown) {
      path.push(rectPath(x, y, w, h, single(radii), "roundRect"));
    },
    fill(...args: unknown[]) {
      if (args.length > 0 && typeof args[0] === "object") {
        problems.push("fill of a Path2D");
        return;
      }
      const colour = flat("fill");
      if (colour === undefined) return;
      for (const sub of path) record(sub, colour);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      const colour = flat("fillRect");
      if (colour === undefined) return;
      record(rectPath(x, y, w, h, 0, "fillRect"), colour);
    },
    clip() {
      // Clipping only hides what lies outside it; the shapes stay as drawn.
    },
    createLinearGradient() {
      return gradient("a linear gradient");
    },
    createRadialGradient() {
      return gradient("a radial gradient");
    },
    createConicGradient() {
      return gradient("a conic gradient");
    },
    createPattern() {
      problems.push("a pattern");
      return null;
    },
    measureText(text: string) {
      return { width: text.length * 8 };
    },
  };
  const curved = (): void => {
    const sub = current();
    if (sub === undefined) {
      path.push({ kind: "poly", points: [], curved: true, closed: false });
    } else {
      sub.curved = true;
    }
  };
  // A full circle of radius `r` about (x, y), from the angle `start`, in its own sub-path or
  // after a moveTo to its centre or its starting point; anything else is a curve.
  const circle = (
    x: number,
    y: number,
    r: number,
    start: number,
    end: number,
  ): void => {
    const [a, b, c, d] = style.matrix;
    const similar = Math.abs(a - d) < TINY && Math.abs(b + c) < TINY;
    const whole = Math.abs(end - start) >= 2 * Math.PI - TINY;
    const sub = current();
    const centre = apply(style.matrix, x, y);
    const from = apply(
      style.matrix,
      x + r * Math.cos(start),
      y + r * Math.sin(start),
    );
    const alone =
      sub === undefined ||
      (!sub.curved &&
        sub.points.length === 1 &&
        [centre, from].some(
          (p) =>
            Math.abs(p.x - sub.points[0].x) < TINY &&
            Math.abs(p.y - sub.points[0].y) < TINY,
        ));
    if (!similar || !whole || !alone || r <= 0) {
      curved();
      return;
    }
    if (sub !== undefined) path.pop();
    path.push({
      kind: "circle",
      x: centre.x,
      y: centre.y,
      r: r * Math.sqrt(Math.abs(a * d - b * c)),
    });
  };
  methods.arc = (
    x: number,
    y: number,
    r: number,
    start: number,
    end: number,
  ) => {
    circle(x, y, r, start, end);
  };
  methods.ellipse = (
    x: number,
    y: number,
    rx: number,
    ry: number,
    _rotation: number,
    start: number,
    end: number,
  ) => {
    if (Math.abs(rx - ry) < TINY) circle(x, y, rx, start, end);
    else curved();
  };
  for (const curve of ["arcTo", "bezierCurveTo", "quadraticCurveTo"]) {
    methods[curve] = curved;
  }
  for (const other of [
    "stroke",
    "strokeRect",
    "fillText",
    "strokeText",
    "drawImage",
    "putImageData",
    "clearRect",
  ]) {
    methods[other] = () => {
      problems.push(other);
    };
  }

  const target = methods as Record<string | symbol, unknown>;
  const ctx = new Proxy(target, {
    get(_, key) {
      if (typeof key === "string" && key in methods) return methods[key];
      if (typeof key === "string" && key in style) {
        return style[key as keyof Style];
      }
      if (key === "canvas") return { width: 1280, height: 720 };
      return (...args: unknown[]) => {
        problems.push(`${String(key)}(${args.length} arguments)`);
      };
    },
    set(_, key, value: unknown) {
      if (typeof key === "string" && key in style && key !== "matrix") {
        (style as unknown as Record<string, unknown>)[key] = value;
        return true;
      }
      problems.push(`setting ${String(key)}`);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;

  return { ctx, shapes, problems };
}

// --- Comparing shapes ----------------------------------------------------------------------

export const CLOSE = 1e-6;

function near(a: number, b: number): boolean {
  return Math.abs(a - b) < CLOSE;
}

function corners(s: Extract<Shape, { kind: "rect" }>): Point[] {
  return [
    { x: s.x, y: s.y },
    { x: s.x + s.w, y: s.y },
    { x: s.x + s.w, y: s.y + s.h },
    { x: s.x, y: s.y + s.h },
  ];
}

function samePolygon(a: readonly Point[], b: readonly Point[]): boolean {
  if (a.length !== b.length) return false;
  const n = a.length;
  for (const order of [b, [...b].reverse()]) {
    for (let shift = 0; shift < n; shift++) {
      let same = true;
      for (let i = 0; i < n && same; i++) {
        const p = a[i];
        const q = order[(i + shift) % n];
        same = near(p.x, q.x) && near(p.y, q.y);
      }
      if (same) return true;
    }
  }
  return false;
}

// A circle, or a rounded square whose radius is half its side, as a circle; else undefined.
function asCircle(s: Shape): { x: number; y: number; r: number } | undefined {
  if (s.kind === "circle") return s;
  if (s.kind === "rect" && near(s.w, s.h) && near(s.r, s.w / 2) && s.r > 0) {
    return { x: s.x + s.w / 2, y: s.y + s.h / 2, r: s.r };
  }
  return undefined;
}

// Whether two shapes are the same: the same colour and, within CLOSE pixels, the same circle
// (centre and radius; a rounded square whose radius is half its side counts as a circle), the
// same rounded rectangle (position, size and radius), or the same polygon (the same corners in
// the same order round it, from any corner, either way round). A rectangle with no rounding is
// the polygon of its four corners.
export function sameShape(a: Shape, b: Shape): boolean {
  if (normalColour(a.colour) !== normalColour(b.colour)) return false;
  const ca = asCircle(a);
  const cb = asCircle(b);
  if (ca !== undefined || cb !== undefined) {
    return (
      ca !== undefined &&
      cb !== undefined &&
      near(ca.x, cb.x) &&
      near(ca.y, cb.y) &&
      near(ca.r, cb.r)
    );
  }
  if (a.kind === "circle" || b.kind === "circle") return false;
  const rounded = (s: Shape) => s.kind === "rect" && s.r !== 0;
  if (rounded(a) || rounded(b)) {
    return (
      a.kind === "rect" &&
      b.kind === "rect" &&
      near(a.x, b.x) &&
      near(a.y, b.y) &&
      near(a.w, b.w) &&
      near(a.h, b.h) &&
      near(a.r, b.r)
    );
  }
  const pa = a.kind === "rect" ? corners(a) : a.points;
  const pb = b.kind === "rect" ? corners(b) : b.points;
  return samePolygon(pa, pb);
}

const round = (n: number) => Math.round(n * 1000) / 1000;

// A shape as short text, for failure messages.
export function describeShape(s: Shape): string {
  if (s.kind === "circle") {
    return `${s.colour} circle radius ${round(s.r)} at (${round(s.x)}, ${round(s.y)})`;
  }
  if (s.kind === "rect") {
    return `${s.colour} rect ${round(s.w)}x${round(s.h)} at (${round(s.x)}, ${round(s.y)}) radius ${round(s.r)}`;
  }
  return `${s.colour} polygon ${s.points.map((p) => `(${round(p.x)}, ${round(p.y)})`).join(" ")}`;
}

// The index in `shapes` from which `run` follows shape by shape, or -1.
export function findRun(
  shapes: readonly Shape[],
  run: readonly Shape[],
): number {
  if (run.length === 0) return 0;
  for (let i = 0; i + run.length <= shapes.length; i++) {
    let same = true;
    for (let j = 0; j < run.length && same; j++) {
      same = sameShape(shapes[i + j], run[j]);
    }
    if (same) return i;
  }
  return -1;
}
