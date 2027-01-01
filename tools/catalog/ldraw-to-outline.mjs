#!/usr/bin/env node
/**
 * LDraw flat fabric part -> 2D cut outline (mm)
 * ==============================================
 *
 * Projects an *unformed* (flat) LDraw sheet-fabric part onto its plane and
 * extracts the outer cut outline plus interior holes.
 *
 * Pipeline
 *   1. Parse the .dat file recursively (sub-files / primitives), applying the
 *      LDraw 4x4 transforms. Collect every triangle / quad (line types 3 & 4).
 *   2. Detect the flat plane as the bounding-box axis with the smallest extent
 *      (unformed LDraw cloth parts are modelled flat, e.g. in the XZ plane).
 *   3. Project onto the remaining two axes and convert LDU -> mm
 *      (1 LDU = 0.4 mm, see LDraw spec).
 *   4. Rasterise the union of all faces (default 40 px/mm, lowered for parts
 *      > 200 mm so the raster stays <= 8000 px), trace the pixel boundary loops
 *      ("crack following"), de-staircase and simplify with Ramer–Douglas–Peucker
 *      (tolerance 0.03 mm).
 *   5. Largest loop = outline. Inner loops = holes; near-circular holes are
 *      emitted as <circle> (centroid + area-equivalent radius), others as an
 *      extra closed <path class="cutout">.
 *
 * The output is NOT a pattern for the original LEGO element; it is the flat
 * silhouette of the CC BY 4.0 LDraw model, which is itself a measured
 * reproduction of the real part.
 *
 * Usage
 *   node tools/catalog/ldraw-to-outline.mjs --ldraw /path/to/ldraw --part 50231 \
 *        [--rotate 0|90|180|270] [--flipX] [--flipY] [--res 40] [--json]
 *
 *   --ldraw   root of an extracted LDraw library (contains parts/ and p/).
 *             Official: https://library.ldraw.org/library/updates/complete.zip
 *             Unofficial (Parts Tracker): https://library.ldraw.org/library/unofficial/ldrawunf.zip
 *             May be repeated; earlier roots win (put the unofficial root first).
 *   Prints a JSON description (outline polygon in mm, holes, bbox, header
 *   metadata) to stdout. `build-catalog.mjs` consumes this module directly.
 */
import fs from 'fs';
import path from 'path';
import { simplify, polygonArea, bbox } from './lib.mjs';

export const LDU_MM = 0.4;

/**
 * `roots` may be a single LDraw root or an array; earlier roots take priority
 * (so pass the unofficial ldrawunf/ root first, then the official ldraw/ root).
 */
export function makeResolver(roots) {
  const list = Array.isArray(roots) ? roots : [roots];
  // case-insensitive index: "s/foo.dat", "48/bar.dat", "50231.dat", "4-4disc.dat"
  const index = new Map();
  for (const root of list.slice().reverse()) {
    for (const sub of ['parts', 'p', 'parts/s', 'p/48', 'p/8']) {
      const d = path.join(root, sub);
      if (!fs.existsSync(d)) continue;
      const prefix = sub.replace(/^parts\/?|^p\/?/, '');
      for (const f of fs.readdirSync(d)) {
        if (!f.toLowerCase().endsWith('.dat')) continue;
        index.set((prefix ? prefix + '/' : '') + f.toLowerCase(), path.join(d, f));
      }
    }
  }
  return (name) => {
    const n = name.replace(/\\/g, '/').toLowerCase();
    const hit = index.get(n);
    if (!hit) throw new Error(`LDraw file not found: ${name}`);
    return hit;
  };
}

const mul = (A, B) => {
  // 4x4 row-major
  const C = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) C[r * 4 + c] += A[r * 4 + k] * B[k * 4 + c];
  return C;
};
const apply = (M, [x, y, z]) => [
  M[0] * x + M[1] * y + M[2] * z + M[3],
  M[4] * x + M[5] * y + M[6] * z + M[7],
  M[8] * x + M[9] * y + M[10] * z + M[11],
];
const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function readHeader(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const get = (re) => { for (const l of lines) { const m = l.match(re); if (m) return m[1].trim(); } return null; };
  return {
    title: lines[0].replace(/^0\s+/, '').trim(),
    name: get(/^0\s+Name:\s*(.*)$/),
    author: get(/^0\s+Author:\s*(.*)$/),
    license: get(/^0\s+!LICENSE\s+(.*)$/),
    ldrawOrg: get(/^0\s+!LDRAW_ORG\s+(.*)$/),
    category: get(/^0\s+!CATEGORY\s+(.*)$/),
    keywords: lines.filter((l) => /^0\s+!KEYWORDS/.test(l)).map((l) => l.replace(/^0\s+!KEYWORDS\s*/, '')).join(', '),
    history: lines.filter((l) => /^0\s+!HISTORY/.test(l)).map((l) => l.replace(/^0\s+!HISTORY\s*/, '')),
  };
}

export function collectTriangles(root, part) {
  const resolve = makeResolver(root);
  const tris = [];
  const walk = (file, M, depth) => {
    if (depth > 30) throw new Error('recursion too deep');
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const t = raw.trim().split(/\s+/);
      if (t[0] === '1') {
        const v = t.slice(2, 14).map(Number);
        const [x, y, z, a, b, c, d, e, f, g, h, i] = v;
        const S = [a, b, c, x, d, e, f, y, g, h, i, z, 0, 0, 0, 1];
        walk(resolve(t.slice(14).join(' ')), mul(M, S), depth + 1);
      } else if (t[0] === '3' || t[0] === '4') {
        const n = t[0] === '3' ? 3 : 4;
        const pts = [];
        for (let k = 0; k < n; k++) pts.push(apply(M, t.slice(2 + 3 * k, 5 + 3 * k).map(Number)));
        tris.push([pts[0], pts[1], pts[2]]);
        if (n === 4) tris.push([pts[0], pts[2], pts[3]]);
      }
    }
  };
  walk(resolve(part.endsWith('.dat') ? part : part + '.dat'), I4, 0);
  return tris;
}

/** Trace boundary loops of a binary raster (1 = filled). Returns loops of [x,y] in pixel-corner coords. */
function traceLoops(img, W, H) {
  const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? img[y * W + x] : 0);
  // Directed crack edges with filled pixel on the LEFT (in y-down coords this
  // yields consistent orientation). Key edges by start vertex.
  const out = new Map(); // vertexKey -> array of end vertices
  const key = (x, y) => y * (W + 1) + x;
  const add = (x0, y0, x1, y1) => { const k = key(x0, y0); if (!out.has(k)) out.set(k, []); out.get(k).push([x1, y1]); };
  for (let y = 0; y <= H; y++) {
    for (let x = 0; x <= W; x++) {
      // horizontal edge between (x,y)-(x+1,y): pixel above (x,y-1), below (x,y)
      if (x < W) {
        const a = at(x, y - 1), b = at(x, y);
        if (a && !b) add(x + 1, y, x, y); // filled above: go left
        else if (!a && b) add(x, y, x + 1, y); // filled below: go right
      }
      if (y < H) {
        const l = at(x - 1, y), r = at(x, y);
        if (l && !r) add(x, y, x, y + 1); // filled left: go down
        else if (!l && r) add(x, y + 1, x, y); // filled right: go up
      }
    }
  }
  const loops = [];
  while (out.size) {
    const [k0, list0] = out.entries().next().value;
    const sx = k0 % (W + 1), sy = Math.floor(k0 / (W + 1));
    const loop = [[sx, sy]];
    let [cx, cy] = list0.pop(); if (!list0.length) out.delete(k0);
    let px = sx, py = sy;
    let guard = 0;
    while (!(cx === sx && cy === sy)) {
      loop.push([cx, cy]);
      const k = key(cx, cy);
      const list = out.get(k);
      if (!list) break;
      let pick = 0;
      if (list.length > 1) {
        // ambiguous saddle: prefer turning so filled stays connected (turn right in y-down = keep 4-connectivity of fill)
        const dx = cx - px, dy = cy - py;
        let best = -Infinity;
        list.forEach(([nx, ny], idx) => { const ex = nx - cx, ey = ny - cy; const cross = dx * ey - dy * ex; if (cross > best) { best = cross; pick = idx; } });
      }
      const [nx, ny] = list.splice(pick, 1)[0];
      if (!list.length) out.delete(k);
      px = cx; py = cy; cx = nx; cy = ny;
      if (++guard > 1e8) throw new Error('trace runaway');
    }
    loops.push(loop);
  }
  return loops;
}

/**
 * Convert an LDraw part into a 2D outline description (mm).
 * opts: rotate (deg, multiple of 90), flipX, flipY, res (px/mm), circleTolerance
 */
export function ldrawToOutline(root, part, opts = {}) {
  // default resolution: 40 px/mm, reduced for very large parts (sails) to cap raster size
  let res = opts.res;
  const tris = collectTriangles(root, part);
  if (!tris.length) throw new Error(`${part}: no faces`);
  const all = tris.flat();
  const ext = [0, 1, 2].map((a) => { const v = all.map((p) => p[a]); return Math.max(...v) - Math.min(...v); });
  const normal = ext.indexOf(Math.min(...ext));
  const axes = [0, 1, 2].filter((a) => a !== normal);
  // 2D projection in mm (u = first remaining axis, v = second)
  let tri2 = tris.map((t) => t.map((p) => [p[axes[0]] * LDU_MM, p[axes[1]] * LDU_MM]));
  const rot = ((opts.rotate ?? 0) % 360 + 360) % 360;
  const tf = ([x, y]) => {
    let X = x, Y = y;
    if (rot === 90) [X, Y] = [-y, x]; else if (rot === 180) [X, Y] = [-x, -y]; else if (rot === 270) [X, Y] = [y, -x];
    if (opts.flipX) X = -X;
    if (opts.flipY) Y = -Y;
    return [X, Y];
  };
  tri2 = tri2.map((t) => t.map(tf));
  const b = bbox(tri2.flat());
  if (!res) res = Math.min(40, Math.floor(8000 / Math.max(b.w, b.h)));
  const pad = 2; // px
  const W = Math.ceil(b.w * res) + 2 * pad, H = Math.ceil(b.h * res) + 2 * pad;
  const img = new Uint8Array(W * H);
  const toPx = ([x, y]) => [(x - b.x0) * res + pad, (y - b.y0) * res + pad];
  for (const t of tri2) {
    const p = t.map(toPx);
    const ys = p.map((q) => q[1]);
    const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)));
    for (let py = y0; py <= y1; py++) {
      const yy = py + 0.5, xs = [];
      for (let i = 0; i < 3; i++) {
        const [ax, ay] = p[i], [bx, by] = p[(i + 1) % 3];
        if ((ay <= yy && by > yy) || (by <= yy && ay > yy)) xs.push(ax + (yy - ay) / (by - ay) * (bx - ax));
      }
      if (xs.length < 2) continue;
      xs.sort((m, n) => m - n);
      // slight dilation (0.5px) so faces that merely touch fuse; contracted again by tracing at pixel edges
      for (let px = Math.max(0, Math.floor(xs[0] - 0.5)); px <= Math.min(W - 1, Math.ceil(xs[1] - 0.5)); px++) img[py * W + px] = 1;
    }
  }
  const loops = traceLoops(img, W, H)
    .map((l) => l.map(([x, y]) => [(x - pad) / res + b.x0, (y - pad) / res + b.y0]))
    .map((l) => ({ pts: l, area: polygonArea(l) }))
    .sort((m, n) => Math.abs(n.area) - Math.abs(m.area));
  const eps = (opts.simplifyEpsMm ?? 0.03);
  // De-staircase: take crack-edge midpoints, then a light 3-tap moving average,
  // then RDP (default tolerance 0.03 mm). Rounds sharp corners by < 1 px.
  const smooth = (pts) => {
    const n = pts.length;
    const mid = pts.map((p, i) => { const q = pts[(i + 1) % n]; return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; });
    return mid.map((p, i) => { const a = mid[(i - 1 + n) % n], c = mid[(i + 1) % n]; return [(a[0] + 2 * p[0] + c[0]) / 4, (a[1] + 2 * p[1] + c[1]) / 4]; });
  };
  const simp = (pts) => { const sm = smooth(pts); const s = simplify(sm.concat([sm[0]]), eps); s.pop(); return s; };
  const outer = simp(loops[0].pts);
  const minHoleArea = (opts.minHoleMm2 ?? 0.05);
  const holes = [], cutouts = [];
  for (const l of loops.slice(1)) {
    if (Math.abs(l.area) < minHoleArea) continue; // raster specks
    const pts = l.pts;
    const hb = bbox(pts);
    const cx = (hb.x0 + hb.x1) / 2, cy = (hb.y0 + hb.y1) / 2;
    const r = Math.sqrt(Math.abs(l.area) / Math.PI);
    const dev = Math.max(...pts.map(([x, y]) => Math.abs(Math.hypot(x - cx, y - cy) - r)));
    if (dev <= Math.max(2 / res, r * (opts.circleTolerance ?? 0.15))) holes.push({ cx, cy, r });
    else cutouts.push(simp(pts));
  }
  // normalise origin to outline bbox
  const ob = bbox(outer);
  const sh = ([x, y]) => [x - ob.x0, y - ob.y0];
  return {
    res,
    plane: ['YZ', 'XZ', 'XY'][normal],
    thicknessMm: ext[normal] * LDU_MM,
    widthMm: ob.w,
    heightMm: ob.h,
    outline: outer.map(sh),
    holes: holes.map((h) => ({ cx: h.cx - ob.x0, cy: h.cy - ob.y0, r: h.r })),
    cutouts: cutouts.map((c) => c.map(sh)),
    triangles: tris.length,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const root = args.flatMap((a, i) => (a === '--ldraw' ? [args[i + 1]] : [])), part = get('--part');
  if (!root.length || !part) { console.error('usage: ldraw-to-outline.mjs --ldraw <dir> [--ldraw <dir2>] --part <id> [--rotate 90] [--flipX] [--flipY] [--res 40]'); process.exit(1); }
  const r = ldrawToOutline(root, part, { rotate: Number(get('--rotate') ?? 0), flipX: args.includes('--flipX'), flipY: args.includes('--flipY'), res: get('--res') ? Number(get('--res')) : undefined });
  const hdr = readHeader(makeResolver(root)(part + '.dat'));
  console.log(JSON.stringify({ header: hdr, ...r, outline: args.includes('--json') ? r.outline : `${r.outline.length} pts` }, null, 2));
}
