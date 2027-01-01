/**
 * Smooth a traced closed polyline into a cut-ready Bezier path.
 * ============================================================
 *
 * LDraw models curved cloth edges as straight facets, and the catalogue traces
 * them from a raster, so raw outlines look "choppy". This module turns them into
 * smooth cubic Bezier curves while keeping intentional sharp features crisp:
 *
 *   1. Corner detection: a vertex is a corner when the edge direction turns by
 *      more than `cornerDeg`, measured over a short arc-length window (`windowMm`)
 *      on each side, so a corner that the tracer split across two vertices is
 *      still found. Close candidates are collapsed (non-maximum suppression).
 *      Corners are kept exactly: points, tips, cusps between scallops, slit ends.
 *   2. Each run between corners is resampled evenly and lightly smoothed with
 *      Taubin (lambda/mu) smoothing (endpoints pinned, so no shrinkage). This removes
 *      facet and raster noise.
 *   3. Runs that are straight within `tol` become a single line; everything else is
 *      fitted with piecewise cubic Beziers (Schneider, "An Algorithm for Automatically
 *      Fitting Digitized Curves", Graphics Gems 1990), error <= `tol`, G1-continuous
 *      inside a run.
 *
 * A closed loop with no corners at all (ovals, round holes) is fitted as one smooth
 * loop with a continuous tangent at the seam.
 */
import { fmt } from './lib.mjs';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const len = (a) => Math.hypot(a[0], a[1]);
const norm = (a) => { const l = len(a); return l > 1e-12 ? [a[0] / l, a[1] / l] : [0, 0]; };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function dedupe(pts, eps = 1e-6) {
  const out = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > eps) out.push(p);
  while (out.length > 1 && dist(out[0], out[out.length - 1]) <= eps) out.pop();
  return out;
}

/** Point at arc distance `d` walking from vertex i (dir = +1 forward / -1 backward) on a closed polyline. */
function walk(pts, cum, total, i, d, dir) {
  const n = pts.length;
  let s = cum[i] + dir * d;
  s = ((s % total) + total) % total;
  // binary search segment containing s
  let lo = 0, hi = n; // cum has n+1 entries
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const a = pts[lo % n], b = pts[(lo + 1) % n];
  const segL = cum[lo + 1] - cum[lo];
  const t = segL > 0 ? (s - cum[lo]) / segL : 0;
  return add(a, mul(sub(b, a), t));
}

function turnDeg(a, p, b) {
  const u = norm(sub(p, a)), v = norm(sub(b, p));
  const c = Math.max(-1, Math.min(1, dot(u, v)));
  return (Math.acos(c) * 180) / Math.PI;
}

export function findCorners(pts, { cornerDeg = 40, windowMm = 0.35 } = {}) {
  const n = pts.length;
  const cum = [0];
  for (let i = 0; i < n; i++) cum.push(cum[i] + dist(pts[i], pts[(i + 1) % n]));
  const total = cum[n];
  const score = pts.map((p, i) => {
    const raw = turnDeg(pts[(i - 1 + n) % n], p, pts[(i + 1) % n]);
    // window cannot exceed the local edge lengths by much, else tiny features smear out
    const w = Math.min(windowMm, total / 8);
    const win = turnDeg(walk(pts, cum, total, i, w, -1), p, walk(pts, cum, total, i, w, +1));
    // A real corner turns by about the same amount at any window size; a tight smooth arc
    // (e.g. a small keyhole circle) turns roughly in proportion to the window. Compare the
    // full window against a 1/3 window to tell them apart.
    const small = turnDeg(walk(pts, cum, total, i, w / 3, -1), p, walk(pts, cum, total, i, w / 3, +1));
    const concentrated = small >= 0.65 * win;
    return { i, raw, win, s: concentrated ? Math.max(raw, win) : 0 };
  });
  const cand = score.filter((c) => c.s > cornerDeg);
  // non-maximum suppression within the window (arc distance), keep the sharpest raw vertex
  const keep = [];
  for (const c of cand) {
    const clash = keep.findIndex((k) => {
      let d = Math.abs(cum[k.i] - cum[c.i]); d = Math.min(d, total - d);
      return d < windowMm * 0.9 && c.raw < cornerDeg && k.raw < cornerDeg;
    });
    if (clash < 0) keep.push(c);
    else if (c.s > keep[clash].s) keep[clash] = c;
  }
  return keep.map((k) => k.i).sort((a, b) => a - b);
}

function resample(run, step) {
  const cum = [0];
  for (let i = 1; i < run.length; i++) cum.push(cum[i - 1] + dist(run[i - 1], run[i]));
  const L = cum[cum.length - 1];
  const n = Math.max(2, Math.round(L / step));
  const out = [];
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const s = (L * k) / n;
    while (j < run.length - 2 && cum[j + 1] < s) j++;
    const segL = cum[j + 1] - cum[j];
    const t = segL > 0 ? (s - cum[j]) / segL : 0;
    out.push(add(run[j], mul(sub(run[j + 1], run[j]), t)));
  }
  return out;
}

function taubin(run, iters, closed) {
  let p = run.map((q) => q.slice());
  const step = (lambda) => {
    const n = p.length;
    const q = p.map((x) => x.slice());
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) continue;
      const a = p[(i - 1 + n) % n], b = p[(i + 1) % n];
      const lap = sub(mul(add(a, b), 0.5), p[i]);
      q[i] = add(p[i], mul(lap, lambda));
    }
    p = q;
  };
  for (let k = 0; k < iters; k++) { step(0.5); step(-0.53); }
  return p;
}

// ---- Schneider cubic fitting ----
const bez = (c, t) => {
  const u = 1 - t;
  return add(add(mul(c[0], u * u * u), mul(c[1], 3 * u * u * t)), add(mul(c[2], 3 * u * t * t), mul(c[3], t * t * t)));
};
const bezD1 = (c, t) => {
  const u = 1 - t;
  return add(add(mul(sub(c[1], c[0]), 3 * u * u), mul(sub(c[2], c[1]), 6 * u * t)), mul(sub(c[3], c[2]), 3 * t * t));
};
const bezD2 = (c, t) => add(mul(add(sub(c[2], mul(c[1], 2)), c[0]), 6 * (1 - t)), mul(add(sub(c[3], mul(c[2], 2)), c[1]), 6 * t));

function chordParams(pts) {
  const u = [0];
  for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + dist(pts[i], pts[i - 1]));
  const L = u[u.length - 1] || 1;
  return u.map((x) => x / L);
}

function generate(pts, u, t1, t2) {
  const p0 = pts[0], p3 = pts[pts.length - 1];
  let C = [[0, 0], [0, 0]], X = [0, 0];
  for (let i = 0; i < pts.length; i++) {
    const t = u[i], s = 1 - t;
    const A1 = mul(t1, 3 * s * s * t), A2 = mul(t2, 3 * s * t * t);
    C[0][0] += dot(A1, A1); C[0][1] += dot(A1, A2); C[1][1] += dot(A2, A2);
    const tmp = sub(pts[i], add(mul(p0, s * s * s + 3 * s * s * t), mul(p3, 3 * s * t * t + t * t * t)));
    X[0] += dot(A1, tmp); X[1] += dot(A2, tmp);
  }
  C[1][0] = C[0][1];
  const det = C[0][0] * C[1][1] - C[0][1] * C[1][0];
  let a1 = 0, a2 = 0;
  if (Math.abs(det) > 1e-12) {
    a1 = (X[0] * C[1][1] - X[1] * C[0][1]) / det;
    a2 = (C[0][0] * X[1] - C[1][0] * X[0]) / det;
  }
  const segL = dist(p0, p3), eps = 1e-6 * segL;
  if (a1 < eps || a2 < eps) { a1 = a2 = segL / 3; }
  return [p0, add(p0, mul(t1, a1)), add(p3, mul(t2, a2)), p3];
}

function reparam(c, pts, u) {
  return u.map((t, i) => {
    const d = sub(bez(c, t), pts[i]);
    const d1 = bezD1(c, t), d2 = bezD2(c, t);
    const den = dot(d1, d1) + dot(d, d2);
    if (Math.abs(den) < 1e-12) return t;
    return Math.max(0, Math.min(1, t - dot(d, d1) / den));
  });
}

function maxErr(c, pts, u) {
  let m = 0, mi = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const e = dist(bez(c, u[i]), pts[i]);
    if (e > m) { m = e; mi = i; }
  }
  return [m, mi];
}

function fitCubic(pts, t1, t2, tol, out, depth = 0) {
  if (pts.length === 2) {
    const d = dist(pts[0], pts[1]) / 3;
    out.push([pts[0], add(pts[0], mul(t1, d)), add(pts[1], mul(t2, d)), pts[1]]);
    return;
  }
  let u = chordParams(pts);
  let c = generate(pts, u, t1, t2);
  let [err, split] = maxErr(c, pts, u);
  if (err <= tol) { out.push(c); return; }
  if (err <= tol * 4) {
    for (let k = 0; k < 20; k++) {
      u = reparam(c, pts, u);
      c = generate(pts, u, t1, t2);
      [err, split] = maxErr(c, pts, u);
      if (err <= tol) { out.push(c); return; }
    }
  }
  if (depth > 40 || pts.length < 4) { out.push(c); return; }
  split = Math.max(1, Math.min(pts.length - 2, split));
  const tc = norm(sub(pts[split - 1], pts[split + 1]));
  fitCubic(pts.slice(0, split + 1), t1, tc, tol, out, depth + 1);
  fitCubic(pts.slice(split), mul(tc, -1), t2, tol, out, depth + 1);
}

/** Tangent at the start of a run, averaged over the first `mm` of arc length. */
function endTangent(run, mm, atEnd) {
  const pts = atEnd ? run.slice().reverse() : run;
  let acc = 0, j = 1;
  while (j < pts.length - 1 && acc + dist(pts[j - 1], pts[j]) < mm) { acc += dist(pts[j - 1], pts[j]); j++; }
  return norm(sub(pts[j], pts[0]));
}

function straightWithin(run, tol) {
  const a = run[0], b = run[run.length - 1];
  const ab = sub(b, a), L = len(ab);
  if (L < 1e-9) return false;
  return run.every((p) => Math.abs((p[0] - a[0]) * ab[1] - (p[1] - a[1]) * ab[0]) / L <= tol);
}

/**
 * @param {number[][]} pts closed polyline (mm), not repeating the first point
 * @returns {{ d: string, segments: object[], corners: number }}
 */
export function smoothClosed(pts, opts = {}) {
  const { cornerDeg = 40, windowMm = 0.35, tol = 0.05, stepMm = 0.15, iters = 4, tangentMm = 0.4 } = opts;
  pts = dedupe(pts);
  const n = pts.length;
  const corners = findCorners(pts, { cornerDeg, windowMm });
  const segs = []; // {type:'L', p0, p1} | {type:'C', c:[p0,p1,p2,p3]}

  const fitRun = (run, t1, t2) => {
    const L = run.reduce((s, p, i) => (i ? s + dist(run[i - 1], p) : 0), 0);
    if (run.length <= 2 || straightWithin(run, tol) || L < 3 * stepMm) {
      segs.push({ type: 'L', p0: run[0], p1: run[run.length - 1] });
      return;
    }
    // small features (keyholes, notches) get a proportionally tighter tolerance and finer sampling
    const xs = run.map((p) => p[0]), ys = run.map((p) => p[1]);
    const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const runTol = Math.max(0.01, Math.min(tol, diag * 0.015));
    const rs = resample(run, Math.min(stepMm, L / 12));
    const sm = taubin(rs, iters, false);
    t1 = t1 ?? endTangent(sm, Math.min(tangentMm, L / 8), false);
    t2 = t2 ?? endTangent(sm, Math.min(tangentMm, L / 8), true);
    const out = [];
    fitCubic(sm, t1, t2, runTol, out);
    for (const c of out) segs.push({ type: 'C', c });
  };

  if (!corners.length) {
    // fully smooth closed loop: smooth as a ring, then fit starting at vertex 0 with a shared seam tangent
    const ring = taubin(resample([...pts, pts[0]], stepMm).slice(0, -1), iters, true);
    const m = ring.length;
    const seamT = norm(sub(ring[1], ring[m - 1]));
    const run = [...ring, ring[0]];
    const out = [];
    fitCubic(run, seamT, mul(seamT, -1), tol, out);
    for (const c of out) segs.push({ type: 'C', c });
  } else {
    for (let k = 0; k < corners.length; k++) {
      const a = corners[k], b = corners[(k + 1) % corners.length];
      const run = [];
      for (let i = a; ; i = (i + 1) % n) { run.push(pts[i]); if (i === b && run.length > 1) break; }
      fitRun(run);
    }
  }

  // serialise
  const start = segs[0].type === 'L' ? segs[0].p0 : segs[0].c[0];
  let d = `M ${fmt(start[0])},${fmt(start[1])}`;
  segs.forEach((s, i) => {
    const last = i === segs.length - 1;
    if (s.type === 'L') { if (!last) d += ` L ${fmt(s.p1[0])},${fmt(s.p1[1])}`; }
    else {
      const [, c1, c2, p] = s.c;
      d += ` C ${fmt(c1[0])},${fmt(c1[1])} ${fmt(c2[0])},${fmt(c2[1])} ${fmt(p[0])},${fmt(p[1])}`;
    }
  });
  d += ' Z';
  return { d, segments: segs, corners: corners.length };
}
