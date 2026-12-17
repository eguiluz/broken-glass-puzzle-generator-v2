import type { Pt } from './shatter';

export type SheetShape = 'rect' | 'rounded' | 'circle' | 'heart';

const STEP = 1; // mm between outline points on curves
const ARC_STEP = (8 * Math.PI) / 180; // largest angle between points on a rounded frame corner

/**
 * Outline of the sheet in mm, filling the W×H box: a rectangle, a rectangle with rounded
 * corners (radius `corner`), an ellipse, or a heart.
 */
export function sheetOutline(shape: SheetShape, W: number, H: number, corner = 0): Pt[] {
  if (shape === 'circle') {
    const perimeter = Math.PI * (3 * (W + H) / 2 - Math.sqrt(((3 * W) / 2 + H / 2) * (W / 2 + (3 * H) / 2)));
    const n = Math.max(64, Math.ceil(perimeter / STEP));
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      return [W / 2 + (W / 2) * Math.cos(a), H / 2 + (H / 2) * Math.sin(a)] as Pt;
    });
  }
  if (shape === 'heart') {
    // The classic heart curve, tip down, stretched to fill the box.
    const n = 480;
    const raw = Array.from({ length: n }, (_, i) => {
      const t = (i / n) * Math.PI * 2;
      const x = 16 * Math.sin(t) ** 3;
      const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
      return [x, y] as Pt;
    });
    const xs = raw.map((q) => q[0]);
    const ys = raw.map((q) => q[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    return dedupe(raw.map(([x, y]) => [((x - x0) / (x1 - x0)) * W, ((y - y0) / (y1 - y0)) * H] as Pt));
  }
  const r = shape === 'rounded' ? Math.max(0, Math.min(corner, W / 2, H / 2)) : 0;
  if (r <= 0) {
    return [
      [0, 0],
      [W, 0],
      [W, H],
      [0, H],
    ];
  }
  const arc = Math.max(4, Math.ceil((r * Math.PI) / 2 / STEP));
  const out: Pt[] = [];
  const corners: [number, number, number][] = [
    [W - r, r, -Math.PI / 2], // top right, from the top edge
    [W - r, H - r, 0], // bottom right
    [r, H - r, Math.PI / 2], // bottom left
    [r, r, Math.PI], // top left
  ];
  for (const [cx, cy, start] of corners)
    for (let i = 0; i <= arc; i++) {
      const a = start + (i / arc) * (Math.PI / 2);
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  return dedupe(out);
}

/** Drop consecutive points closer than a micron (also across the closing seam). */
function dedupe(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-3) out.push(p);
  }
  while (out.length > 2 && Math.hypot(out[0][0] - out.at(-1)![0], out[0][1] - out.at(-1)![1]) <= 1e-3) out.pop();
  return out;
}

/**
 * The outline pushed outwards by `d` mm: the outer edge of a frame of that width around
 * the sheet. Corners stay sharp (mitred), and where the offset folds over itself (the
 * notch of the heart) the loop is cut away.
 */
export function offsetOutline(outline: Pt[], d: number): Pt[] {
  const n = outline.length;
  if (n < 3 || d <= 0) return outline.slice();
  // Shoelace sign: with y pointing down a positive area runs clockwise on screen.
  let area = 0;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % n];
    area += x0 * y1 - x1 * y0;
  }
  const s = area > 0 ? 1 : -1;
  const normal = (a: Pt, b: Pt): Pt => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(s * (b[1] - a[1])) / len, (-s * (b[0] - a[0])) / len];
  };
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const p = outline[i];
    const n1 = normal(outline[(i - 1 + n) % n], p);
    const n2 = normal(p, outline[(i + 1) % n]);
    const turn = Math.atan2(n1[0] * n2[1] - n1[1] * n2[0], n1[0] * n2[0] + n1[1] * n2[1]);
    // Convex corner sharper than a few degrees: round it with an arc of radius d, so the
    // frame is never thinner than d there (a miter would be a long, brittle spike).
    if (turn * s > 0 && Math.abs(turn) > ARC_STEP) {
      const a0 = Math.atan2(n1[1], n1[0]);
      const steps = Math.ceil(Math.abs(turn) / ARC_STEP);
      for (let k = 0; k <= steps; k++) {
        const a = a0 + (turn * k) / steps;
        pts.push([p[0] + d * Math.cos(a), p[1] + d * Math.sin(a)]);
      }
      continue;
    }
    // Sharp concave corner: offset both edges and let removeLoops trim where they cross
    // (a miter here can point back into the sheet).
    if (Math.abs(turn) > ARC_STEP) {
      pts.push([p[0] + n1[0] * d, p[1] + n1[1] * d], [p[0] + n2[0] * d, p[1] + n2[1] * d]);
      continue;
    }
    let mx = n1[0] + n2[0];
    let my = n1[1] + n2[1];
    const ml = Math.hypot(mx, my);
    if (ml < 1e-9) {
      pts.push([p[0] + n1[0] * d, p[1] + n1[1] * d]);
      continue;
    }
    mx /= ml;
    my /= ml;
    // Gentle bend: miter.
    const k = d / (mx * n1[0] + my * n1[1]);
    pts.push([p[0] + mx * k, p[1] + my * k]);
  }
  return removeLoops(pushOut(removeLoops(pts), outline, d));
}

/**
 * Where curves bend tighter than the frame (the tip of the heart) the offset can still
 * pass a little closer than d to some outline point: move those points straight away
 * from it until they are d clear.
 */
function pushOut(ring: Pt[], outline: Pt[], d: number): Pt[] {
  return ring.map((q) => {
    let out = q;
    for (let pass = 0; pass < 3; pass++) {
      let best = Infinity;
      let near: Pt = outline[0];
      for (let i = 0; i < outline.length; i++) {
        const c = closestOnSegment(out, outline[i], outline[(i + 1) % outline.length]);
        const dist = Math.hypot(out[0] - c[0], out[1] - c[1]);
        if (dist < best) {
          best = dist;
          near = c;
        }
      }
      if (best >= d - 1e-6 || best < 1e-9) break;
      const k = d / best;
      out = [near[0] + (out[0] - near[0]) * k, near[1] + (out[1] - near[1]) * k];
    }
    return out;
  });
}

function closestOnSegment(p: Pt, a: Pt, b: Pt): Pt {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return [a[0] + t * dx, a[1] + t * dy];
}

/** Cut out the parts of a closed polyline that cross back over it, keeping the outer path. */
function removeLoops(pts: Pt[]): Pt[] {
  // Start from the leftmost point: it lies on the hull, so no loop spans the seam.
  let first = 0;
  for (let i = 1; i < pts.length; i++) if (pts[i][0] < pts[first][0]) first = i;
  let ring = [...pts.slice(first), ...pts.slice(0, first)];
  for (let guard = 0; guard < 2000; guard++) {
    const n = ring.length;
    let cut: { i: number; j: number; at: Pt } | undefined;
    search: for (let i = 0; i < n; i++)
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue; // neighbours across the seam
        const at = crossing(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]);
        if (at) {
          cut = { i, j, at };
          break search;
        }
      }
    if (!cut) return ring;
    const { i, j, at } = cut;
    // Two candidate rings; the loop is the smaller one.
    const inner = [at, ...ring.slice(i + 1, j + 1)];
    const outer = [...ring.slice(0, i + 1), at, ...ring.slice(j + 1)];
    ring = Math.abs(ringArea(outer)) >= Math.abs(ringArea(inner)) ? outer : inner;
  }
  return ring;
}

function ringArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const P = pts[i];
    const Q = pts[(i + 1) % pts.length];
    a += P[0] * Q[1] - Q[0] * P[1];
  }
  return a / 2;
}

function crossing(a: Pt, b: Pt, c: Pt, d: Pt): Pt | undefined {
  const rx = b[0] - a[0], ry = b[1] - a[1];
  const sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return undefined;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  if (t <= 1e-9 || t >= 1 - 1e-9 || u <= 1e-9 || u >= 1 - 1e-9) return undefined;
  return [a[0] + t * rx, a[1] + t * ry];
}
