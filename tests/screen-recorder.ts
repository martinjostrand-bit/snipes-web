import { normalColour, recordingContext, type Shape } from "./recorder";

// Spec 3.1 and 3.4: a recording 2D context for the screens drawn in the 680 x 460 reference
// frame (the start screen's way, as in tests/unit/start-screen.test.ts, WP 22). It extends the
// recording context of recorder.ts, which lists every filled shape in canvas pixels, to record
// also:
//
// - the global alpha each filled shape was filled with;
// - the text drawn with `fillText`: its left and right edges, its y, size, font, baseline,
//   colour and global alpha. The recording context's monospace characters are 0.6 of the font
//   size wide, and `letterSpacing` adds its spacing after every character, as in the browsers;
//   the right edge leaves out the spacing after the last character. Text with letter spacing
//   may be drawn character by character or with `letterSpacing`;
// - the rectangles and rounded rectangles stroked, with their colour and line width.

export interface Text {
  readonly text: string;
  /** Left and right edge of what is drawn, without the spacing after the last character. */
  readonly left: number;
  readonly right: number;
  readonly y: number;
  readonly size: number;
  readonly font: string;
  readonly baseline: string;
  readonly colour: string;
  readonly alpha: number;
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly r: number;
}

export interface Stroke {
  readonly colour: string;
  readonly width: number;
  readonly rects: readonly Box[];
}

export interface Drawing {
  readonly shapes: readonly Shape[];
  /** The global alpha each shape was filled with. */
  readonly alphas: readonly number[];
  readonly texts: readonly Text[];
  readonly strokes: readonly Stroke[];
  readonly problems: readonly string[];
}

function fontSize(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  return match === null ? Number.NaN : Number(match[1]);
}

function radius(r: unknown): number {
  if (typeof r === "number") return r;
  if (Array.isArray(r) && typeof r[0] === "number") return r[0];
  return 0;
}

export function recordScreen(
  draw: (ctx: CanvasRenderingContext2D) => void,
): Drawing {
  const rec = recordingContext();
  const base = rec.ctx;
  const alphas: number[] = [];
  const texts: Text[] = [];
  const strokes: Stroke[] = [];
  let spacing = "0px";
  const spacings: string[] = [];
  let rects: Box[] = [];
  const matrix = (): DOMMatrix2DInit => base.getTransform();
  const spacingPx = (): number => Number.parseFloat(spacing) || 0;
  const measure = (text: string): number =>
    [...text].length * (0.6 * fontSize(base.font) + spacingPx());
  const colour = (style: unknown): string =>
    typeof style === "string" ? normalColour(style) : "not a colour";
  const withAlpha = (fill: () => void): void => {
    const before = rec.shapes.length;
    fill();
    for (let i = before; i < rec.shapes.length; i++) {
      alphas.push(base.globalAlpha);
    }
  };
  const box = (x: number, y: number, w: number, h: number, r: number): Box => {
    const { a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = matrix();
    const x0 = a * x + c * y + e;
    const y0 = b * x + d * y + f;
    const x1 = a * (x + w) + c * (y + h) + e;
    const y1 = b * (x + w) + d * (y + h) + f;
    return {
      x: Math.min(x0, x1),
      y: Math.min(y0, y1),
      w: Math.abs(x1 - x0),
      h: Math.abs(y1 - y0),
      r: Math.abs(a) * r,
    };
  };
  const methods: Record<string, unknown> = {
    fill(rule?: CanvasFillRule) {
      withAlpha(() => base.fill(rule));
    },
    fillRect(x: number, y: number, w: number, h: number) {
      withAlpha(() => base.fillRect(x, y, w, h));
    },
    save() {
      spacings.push(spacing);
      base.save();
    },
    restore() {
      spacing = spacings.pop() ?? spacing;
      base.restore();
    },
    beginPath() {
      rects = [];
      base.beginPath();
    },
    rect(x: number, y: number, w: number, h: number) {
      rects.push(box(x, y, w, h, 0));
      base.rect(x, y, w, h);
    },
    roundRect(x: number, y: number, w: number, h: number, r?: unknown) {
      rects.push(box(x, y, w, h, radius(r)));
      base.roundRect(x, y, w, h, r as number);
    },
    stroke() {
      strokes.push({
        colour: colour(base.strokeStyle),
        width: base.lineWidth * Math.abs(matrix().a ?? 1),
        rects: [...rects],
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      strokes.push({
        colour: colour(base.strokeStyle),
        width: base.lineWidth * Math.abs(matrix().a ?? 1),
        rects: [box(x, y, w, h, 0)],
      });
    },
    fillText(text: string, x: number, y: number) {
      const { a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = matrix();
      const scale = Math.abs(a);
      const width = measure(text) * scale;
      const ax = a * x + c * y + e;
      const ay = b * x + d * y + f;
      const align = String(base.textAlign);
      const left =
        align === "center"
          ? ax - width / 2
          : align === "right" || align === "end"
            ? ax - width
            : ax;
      texts.push({
        text,
        left,
        right: left + width - spacingPx() * scale,
        y: ay,
        size: fontSize(base.font) * scale,
        font: base.font,
        baseline: String(base.textBaseline),
        colour: colour(base.fillStyle),
        alpha: base.globalAlpha,
      });
    },
    measureText(text: string) {
      const width = measure(text);
      const size = fontSize(base.font);
      return {
        width,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: width,
        actualBoundingBoxAscent: 0.7 * size,
        actualBoundingBoxDescent: 0.2 * size,
        fontBoundingBoxAscent: 0.8 * size,
        fontBoundingBoxDescent: 0.2 * size,
      };
    },
  };
  const ctx = new Proxy(
    {},
    {
      get(_, key) {
        if (typeof key === "string" && key in methods) return methods[key];
        if (key === "letterSpacing") return spacing;
        return Reflect.get(base, key) as unknown;
      },
      set(_, key, value: unknown) {
        if (key === "letterSpacing") spacing = String(value);
        else Reflect.set(base, key, value);
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  draw(ctx);
  return {
    shapes: rec.shapes,
    alphas,
    texts,
    strokes,
    problems: rec.problems,
  };
}
