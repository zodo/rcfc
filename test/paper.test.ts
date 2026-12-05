import { describe, expect, it } from "bun:test";
import { flattenPaper, sheetCrop } from "../src/domain/paper";

const W = 192;
const H = 128;

/** Grey photographed paper with a vignette, and a coloured paper piece in the middle. */
function photo(fill?: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const v = 245 - 40 * ((x / W - 0.3) ** 2 + (y / H - 0.3) ** 2); // ~245 to ~225
      const inside = x > 50 && x < 140 && y > 35 && y < 95;
      const c: [number, number, number] = fill ? fill(x, y) : inside ? [0.85 * v, 0.4 * v, 0.3 * v] : [v, v, v * 1.01];
      px.set([...c, 255], (y * W + x) * 4);
    }
  return px;
}
const at = (px: Uint8ClampedArray, x: number, y: number) => Array.from(px.slice((y * W + x) * 4, (y * W + x) * 4 + 3));

describe("flattenPaper", () => {
  it("turns the vignetted paper pure white and keeps the paper piece's colour", () => {
    const px = photo();
    expect(flattenPaper(px, W, H)).toBe(true);
    for (const [x, y] of [[2, 2], [W - 3, H - 3], [30, 64], [170, 20], [96, 110]]) expect(at(px, x, y)).toEqual([255, 255, 255]);
    const [r, g, b] = at(px, 96, 64);
    // The piece was 0.85 / 0.4 / 0.3 of the paper's brightness: same after flattening.
    expect(r).toBeGreaterThan(205);
    expect(r).toBeLessThan(225);
    expect(Math.abs(g - 102)).toBeLessThan(8);
    expect(Math.abs(b - 77)).toBeLessThan(8);
  });

  it("leaves a picture alone when the scene fills the whole frame", () => {
    const px = photo((x, y) => [(x * 7) % 255, (y * 5) % 255, 90]);
    const before = px.slice();
    expect(flattenPaper(px, W, H)).toBe(false);
    expect(px).toEqual(before);
  });

  it("removes grain and a stray sheet edge outside the scene, keeps a pale piece at its edge", () => {
    let seed = 1;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 8;
    const px = photo((x, y) => {
      const v = 238 + noise();
      if (x > 60 && x < 130 && y > 40 && y < 90) return [210, 100, 70]; // coloured piece
      if (x >= 130 && x < 140 && y > 40 && y < 90) return [150, 160, 150]; // pale grey-green piece at its edge
      if (x === 170 || x === 171) return [200, 200, 200]; // thin sheet edge, far from the scene
      return [v, v, v];
    });
    expect(flattenPaper(px, W, H)).toBe(true);
    expect(Math.min(...at(px, 170, 64))).toBeGreaterThanOrEqual(252); // sheet edge gone
    // Grain is gone: at most 3 levels from white (invisible).
    for (const [x, y] of [[20, 20], [100, 115], [180, 100], [40, 60]]) expect(Math.min(...at(px, x, y))).toBeGreaterThanOrEqual(252);
    const [r, g, b] = at(px, 135, 64);
    expect(Math.abs(r - 160)).toBeLessThan(10);
    expect(g).toBeGreaterThan(r);
    expect(b).toBeLessThan(g);
  });

  it("leaves dark or coloured backgrounds alone", () => {
    expect(flattenPaper(photo(() => [60, 70, 80]), W, H)).toBe(false);
    expect(flattenPaper(photo(() => [240, 180, 120]), W, H)).toBe(false);
  });
});

describe("sheetCrop", () => {
  /** White paper with whatever `draw` paints. */
  function paper(draw: (x: number, y: number) => number[] | null): Uint8ClampedArray {
    const px = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.set([...(draw(x, y) ?? [255, 255, 255]), 255], (y * W + x) * 4);
    return px;
  }

  it("trims to the drawing, its drawn shadow included", () => {
    const px = paper((x, y) => (x >= 40 && x < 80 && y >= 30 && y < 90 ? [200, 80, 60] : x >= 80 && x < 86 && y >= 34 && y < 94 ? [200, 200, 200] : null));
    const c = sheetCrop(px, W, H)!;
    expect([c.x, c.y, c.x + c.w, c.y + c.h]).toEqual([40, 30, 86, 94]);
  });

  it("adds paper on one side so a symmetric drawing sits on its mirror line, not counting its shadow", () => {
    // a symmetric figure (a head over wider shoulders) around x = 70, its grey shadow falling 16 px to the right
    const figure = (x: number, y: number) => (y >= 20 && y < 50 && Math.abs(x - 70) < 12) || (y >= 50 && y < 110 && Math.abs(x - 70) < 30);
    const px = paper((x, y) => (figure(x, y) ? [210, 120, 60] : figure(x - 16, y) ? [205, 205, 205] : null));
    const c = sheetCrop(px, W, H)!;
    expect(c.x + c.w).toBe(116);
    expect(c.right).toBe(0);
    // the middle of the sheet, extra paper included, is the figure's (to the quarter-size mask and the 2 px search step)
    expect(Math.abs((c.x - c.left + c.x + c.w) / 2 - 70)).toBeLessThanOrEqual(4);
  });

  it("leaves a drawing that isn't symmetric centred on its box", () => {
    // an L: no line mirrors it well
    const px = paper((x, y) => ((x >= 30 && x < 50 && y >= 20 && y < 110) || (x >= 30 && x < 150 && y >= 90 && y < 110) ? [60, 90, 160] : null));
    const c = sheetCrop(px, W, H)!;
    expect([c.left, c.right]).toEqual([0, 0]);
  });

  it("finds nothing on blank paper", () => {
    expect(sheetCrop(paper(() => null), W, H)).toBeNull();
  });
});
