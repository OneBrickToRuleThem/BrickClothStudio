// Shared helpers for catalogue tooling.
// Only dependency: svgpath (already a runtime dependency of Brick Cloth Studio).
import svgpath from 'svgpath';
import zlib from 'zlib';

/** Flatten an SVG path string into an array of polylines (one per subpath), in path user units. */
export function flattenPath(d, { transform = null, steps = 16 } = {}) {
  let p = svgpath(d);
  if (transform) p = p.transform(transform);
  p = p.abs().unarc().unshort();
  const polys = [];
  let cur = null, cx = 0, cy = 0, sx = 0, sy = 0;
  p.iterate((seg) => {
    const c = seg[0];
    if (c === 'M') { cur = [[seg[1], seg[2]]]; polys.push(cur); cx = sx = seg[1]; cy = sy = seg[2]; return; }
    if (c === 'L') { cur.push([seg[1], seg[2]]); cx = seg[1]; cy = seg[2]; return; }
    if (c === 'H') { cur.push([seg[1], cy]); cx = seg[1]; return; }
    if (c === 'V') { cur.push([cx, seg[1]]); cy = seg[1]; return; }
    if (c === 'C') {
      const [, x1, y1, x2, y2, x, y] = seg;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        cur.push([u*u*u*cx + 3*u*u*t*x1 + 3*u*t*t*x2 + t*t*t*x, u*u*u*cy + 3*u*u*t*y1 + 3*u*t*t*y2 + t*t*t*y]);
      }
      cx = x; cy = y; return;
    }
    if (c === 'Q') {
      const [, x1, y1, x, y] = seg;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        cur.push([u*u*cx + 2*u*t*x1 + t*t*x, u*u*cy + 2*u*t*y1 + t*t*y]);
      }
      cx = x; cy = y; return;
    }
    if (c === 'Z' || c === 'z') { cx = sx; cy = sy; cur.closed = true; return; }
    throw new Error('unsupported segment ' + c);
  });
  return polys;
}

export function bbox(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

export function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; }
  return a / 2;
}

/** Ramer–Douglas–Peucker simplification of a polyline. */
export function simplify(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const dist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = dx * dx + dy * dy;
    if (!L) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L; t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };
  const out = [pts[0]];
  const rec = (s, e) => {
    let md = 0, mi = -1;
    for (let i = s + 1; i < e; i++) { const dd = dist(pts[i], pts[s], pts[e]); if (dd > md) { md = dd; mi = i; } }
    if (md > eps) { rec(s, mi); rec(mi, e); } else { out.push(pts[e]); }
  };
  rec(0, pts.length - 1);
  return out;
}

export const fmt = (n) => { const v = Math.round(n * 1000) / 1000; return (Object.is(v, -0) ? 0 : v).toString(); };

export function polyToPathD(pts) {
  return 'M ' + pts.map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(' L ') + ' Z';
}

/** Rasterise polygons (even-odd) into a greyscale PNG buffer, for quick visual QA. 10 mm grid dotted. */
export function rasterPng(polys, { scale = 8, pad = 2, circles = [] } = {}) {
  const all = polys.flat()
    .concat(circles.map(c => [c.cx - c.r, c.cy - c.r]))
    .concat(circles.map(c => [c.cx + c.r, c.cy + c.r]));
  const b = bbox(all);
  const W = Math.ceil((b.w + 2 * pad) * scale), H = Math.ceil((b.h + 2 * pad) * scale);
  const img = new Uint8Array(W * H).fill(255);
  const tx = (x) => (x - b.x0 + pad) * scale, ty = (y) => (y - b.y0 + pad) * scale;
  const fillPolys = (ps, val) => {
    for (let py = 0; py < H; py++) {
      const yy = py + 0.5, xs = [];
      for (const poly of ps) for (let i = 0; i < poly.length; i++) {
        const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
        const y0 = ty(ay), y1 = ty(by);
        if ((y0 <= yy && y1 > yy) || (y1 <= yy && y0 > yy)) xs.push(tx(ax) + (yy - y0) / (y1 - y0) * (tx(bx) - tx(ax)));
      }
      xs.sort((a, c) => a - c);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let px = Math.max(0, Math.ceil(xs[k] - 0.5)); px < Math.min(W, xs[k + 1]); px++) img[py * W + px] ^= val;
      }
    }
  };
  fillPolys(polys, 0xA0);
  for (const c of circles) {
    const n = 48, pts = [];
    for (let i = 0; i < n; i++) pts.push([c.cx + c.r * Math.cos(2 * Math.PI * i / n), c.cy + c.r * Math.sin(2 * Math.PI * i / n)]);
    fillPolys([pts], 0xA0);
  }
  for (let gx = Math.ceil(b.x0 / 10) * 10; gx <= b.x1; gx += 10) { const px = Math.round(tx(gx)); for (let py = 0; py < H; py += 3) if (px >= 0 && px < W) img[py * W + px] = 0; }
  for (let gy = Math.ceil(b.y0 / 10) * 10; gy <= b.y1; gy += 10) { const py = Math.round(ty(gy)); for (let px = 0; px < W; px += 3) if (py >= 0 && py < H) img[py * W + px] = 0; }
  return encodePng(img, W, H);
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) { let c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(gray, W, H) {
  const raw = Buffer.alloc((W + 1) * H);
  for (let y = 0; y < H; y++) { raw[y * (W + 1)] = 0; Buffer.from(gray.buffer, y * W, W).copy(raw, y * (W + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
