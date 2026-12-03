// A study card's shadows, drawn once on a canvas instead of blurred by CSS.
// The turning card narrows and slants its shadow every frame (src/ui/turn.ts),
// and WebKit redraws a CSS `filter: blur()` layer at each new scale: the lift
// shadow's 22 px blur over a whole card took frames on an iPad. A canvas is
// moved and scaled as it is, never redrawn.

/** One layer, as CSS would draw `filter: blur(blur)` on the card's shape moved down by `y`. */
interface Layer {
  y: number;
  blur: number;
  alpha: number;
}

/** Resting on the table, and picked up (src/ui/body.ts fades one into the other). */
const KINDS = {
  rest: { res: 1, layers: [{ y: 1, blur: 0.5, alpha: 0.22 }, { y: 3, blur: 3.5, alpha: 0.18 }] },
  lift: { res: 0.25, layers: [{ y: 6, blur: 4, alpha: 0.16 }, { y: 24, blur: 22, alpha: 0.28 }] }, // that blurred, a quarter of the pixels is plenty
} satisfies Record<string, { res: number; layers: Layer[] }>;
const RADIUS = 4;

const drawn = new Map<string, HTMLCanvasElement>();

function draw(w: number, h: number, kind: keyof typeof KINDS, rgb: string, m: number): HTMLCanvasElement {
  const key = `${kind} ${w}x${h} ${rgb}`;
  let c = drawn.get(key);
  if (c) return c;
  const { res, layers } = KINDS[kind];
  c = document.createElement("canvas");
  c.width = Math.ceil((w + 2 * m) * res);
  c.height = Math.ceil((h + 2 * m) * res);
  const ctx = c.getContext("2d")!;
  // The shape is drawn off the canvas and only its shadow falls on it (its offset is in canvas pixels).
  const off = c.width + 10;
  for (const l of layers) {
    ctx.shadowColor = `rgba(${rgb}, ${l.alpha})`;
    ctx.shadowBlur = 2 * l.blur * res; // a canvas shadow's blur is twice its standard deviation; CSS blur() is the deviation
    ctx.shadowOffsetX = off;
    ctx.shadowOffsetY = l.y * res;
    ctx.beginPath();
    ctx.roundRect(m * res - off, m * res, w * res, h * res, RADIUS * res);
    ctx.fill();
  }
  drawn.set(key, c);
  return c;
}

/** The card's shadow of this kind, `w`×`h` px, for a `.sh` to hold. */
export function cardShadow(w: number, h: number, kind: keyof typeof KINDS): HTMLCanvasElement {
  const rgb = getComputedStyle(document.documentElement).getPropertyValue("--shadow").trim().split(/\s+/).join(", ");
  const most = Math.max(...KINDS[kind].layers.map((l) => l.y + 3 * l.blur));
  const m = Math.ceil(most);
  const src = draw(w, h, kind, rgb, m);
  const c = document.createElement("canvas");
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(src, 0, 0);
  // Android may clear a canvas while the app is away: drawn again when it comes back.
  c.addEventListener("contextrestored", () => {
    drawn.delete(`${kind} ${w}x${h} ${rgb}`);
    ctx.drawImage(draw(w, h, kind, rgb, m), 0, 0);
  });
  // Stretched with the card, not sized once: the pile settles after the card is laid (its buttons come in,
  // Safari's bars show and hide), and a shadow drawn for the old size stuck out on one side. Blurred, the few
  // px of stretch don't show.
  Object.assign(c.style, { position: "absolute", left: `${-m}px`, top: `${-m}px`, width: `calc(100% + ${2 * m}px)`, height: `calc(100% + ${2 * m}px)` });
  return c;
}
