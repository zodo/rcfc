import { describe, expect, it } from "bun:test";
import { flattenPaper, liftPieces } from "../src/domain/paper";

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

describe("liftPieces", () => {
  /** White paper with a soft shadow on the left, a coloured piece, and a white piece ringed by a grey outline. */
  function flat(): Uint8ClampedArray {
    const px = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        let c = [255, 255, 255];
        if (x >= 20 && x < 40 && y > 30 && y < 100) c = [200, 200, 200]; // drawn shadow
        if (x > 50 && x < 90 && y > 35 && y < 95) c = [210, 100, 70]; // coloured piece
        if (x > 110 && x < 160 && y > 35 && y < 95) c = x < 113 || x > 156 || y < 38 || y > 91 ? [90, 90, 90] : [252, 252, 252]; // white piece, outlined
        px.set([...c, 255], (y * W + x) * 4);
      }
    return px;
  }
  const rgba = (px: Uint8ClampedArray, x: number, y: number) => Array.from(px.slice((y * W + x) * 4, (y * W + x) * 4 + 4));

  it("makes white paper transparent, shadows black at their darkness, pieces opaque under the lamp", () => {
    const px = flat();
    liftPieces(px, W, H, 0.9);
    expect(rgba(px, 5, 5)[3]).toBe(0); // paper
    const s = rgba(px, 30, 64);
    expect(s.slice(0, 3)).toEqual([0, 0, 0]);
    expect(Math.abs(s[3] - 55)).toBeLessThanOrEqual(1); // 1 - 200/255
    expect(rgba(px, 70, 64)).toEqual([189, 90, 63, 255]); // 0.9 × the piece
    const w = rgba(px, 135, 64); // the white piece stays white paper
    expect(w[3]).toBe(255);
    expect(Math.min(...w.slice(0, 3))).toBeGreaterThan(220);
  });

  it("keeps a white gap enclosed by a piece, and lifts the grey line at a piece's outer edge", () => {
    const px = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        let c = [255, 255, 255];
        if (x === 39) c = [190, 190, 190]; // the grey line where the piece meets the paper
        if (x >= 40 && x < 150 && y > 20 && y < 110) c = [212, 176, 72]; // a yellow piece
        if (x >= 79 && x < 111 && y > 44 && y < 86) c = [236, 226, 200]; // the gap's light cut edge
        if (x >= 80 && x < 110 && y > 45 && y < 85) c = x < 88 ? [215, 215, 215] : [255, 255, 255]; // a gap in it, shadowed on one side
        px.set([...c, 255], (y * W + x) * 4);
      }
    liftPieces(px, W, H, 1);
    expect(rgba(px, 100, 64)[3]).toBe(255); // enclosed white stays (it may be a white piece)
    // the edge line reads as shadow, not a pale rim: over a black card at most half as bright as it was
    const [er, , , ea] = rgba(px, 39, 64);
    expect((er * ea) / 255).toBeLessThan(190 / 2);
    expect(rgba(px, 60, 64)).toEqual([212, 176, 72, 255]); // the piece
  });
});
