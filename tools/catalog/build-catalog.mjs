#!/usr/bin/env node
/**
 * Build the community outline catalogue
 * =====================================
 *
 * Reads tools/catalog/manifest.json and writes, for every entry:
 *   community-scans/catalog/<id>.svg      normalised cut-ready SVG (mm)
 *   community-scans/catalog/catalog.json  machine-readable index
 *
 * Usage
 *   node tools/catalog/build-catalog.mjs --ldraw /path/to/ldrawunf --ldraw /path/to/ldraw [--preview /tmp/previews]
 *
 *   --ldraw    LDraw library roots (repeatable; earlier wins). Needed for kind=ldraw.
 *              Official:   https://library.ldraw.org/library/updates/complete.zip   (unzip -> ldraw/)
 *              Unofficial: https://library.ldraw.org/library/unofficial/ldrawunf.zip (unzip -> ldrawunf/)
 *   --preview  optional directory to write greyscale PNG previews (10 mm dotted grid) for QA.
 *   --only     optional comma-separated list of ids to rebuild (others are kept from catalog.json).
 *
 * Normalised SVG format (see community-scans/catalog/README.md):
 *   - width/height in mm, viewBox "0 0 W H" (1 user unit = 1 mm), origin = outline bbox corner
 *   - exactly one <path id="outline"> (single closed subpath, fill none, stroke #ff0000 0.1)
 *   - attachment holes as <circle class="hole">, non-circular interior cuts as <path class="cutout">
 *   - XML comment header with name, source, author, license, retrieval date, modifications
 */
import fs from 'fs';
import path from 'path';
import svgpath from 'svgpath';
import { ldrawToOutline, readHeader, makeResolver } from './ldraw-to-outline.mjs';
import { flattenPath, bbox, polygonArea, fmt, polyToPathD, rasterPng } from './lib.mjs';
import { smoothClosed } from './smooth.mjs';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const OUT = path.join(REPO, 'community-scans/catalog');
const args = process.argv.slice(2);
const multi = (k) => args.flatMap((a, i) => (a === k ? [args[i + 1]] : []));
const ldrawRoots = multi('--ldraw');
const previewDir = multi('--preview')[0];
const only = multi('--only')[0]?.split(',');

const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'tools/catalog/manifest.json'), 'utf8'));
const RETRIEVED = manifest.retrieved;
const STROKE = 'fill="none" stroke="#ff0000" stroke-width="0.1"';

const LDRAW_LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
const LDRAW_CA_URL = 'https://www.ldraw.org/article/349.html';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// XML comments may not contain "--"
const cmt = (s) => String(s).replace(/-{2,}/g, (m) => m.split('').join(' '));

function svgDoc({ id, name, w, h, outlineD, holes, cutouts, header }) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!--',
    ...header.map((l) => '  ' + cmt(l)),
    '-->',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(w)}mm" height="${fmt(h)}mm" viewBox="0 0 ${fmt(w)} ${fmt(h)}" data-catalog-id="${esc(id)}">`,
    `  <title>${esc(name)}</title>`,
    `  <path id="outline" class="outline" d="${outlineD}" ${STROKE}/>`,
    ...holes.map((c) => `  <circle class="hole" cx="${fmt(c.cx)}" cy="${fmt(c.cy)}" r="${fmt(c.r)}" ${STROKE}/>`),
    ...cutouts.map((d) => `  <path class="cutout" d="${d}" ${STROKE}/>`),
    '</svg>',
    '',
  ];
  return lines.join('\n');
}

/** Split an SVG path into absolute subpath strings. */
function splitSubpaths(d) {
  const subs = [];
  let cur = null;
  svgpath(d).abs().iterate((seg) => {
    if (seg[0] === 'M') { cur = [seg]; subs.push(cur); } else cur.push(seg);
  });
  return subs.map((segs) => segs.map((s) => s[0] + s.slice(1).join(' ')).join(' '));
}

function buildLdraw(e) {
  if (!ldrawRoots.length) throw new Error('kind=ldraw entries need --ldraw <root>');
  const resolve = makeResolver(ldrawRoots);
  const file = resolve(e.part + '.dat');
  const hdr = readHeader(file);
  const unofficial = /Unofficial/i.test(hdr.ldrawOrg ?? '');
  if (!!e.unofficial !== unofficial) throw new Error(`${e.id}: manifest unofficial flag mismatch (${hdr.ldrawOrg})`);
  if (!/CC BY/.test(hdr.license ?? '')) throw new Error(`${e.id}: unexpected licence line: ${hdr.license}`);
  const r = ldrawToOutline(ldrawRoots, e.part, { rotate: e.rotate ?? 0 });
  const editors = [...new Set(hdr.history.map((h) => (h.match(/\[([^\]]+)\]/) || [])[1]).filter((u) => u && !/^PTadmin$/i.test(u)))];
  const url = `https://library.ldraw.org/library/${unofficial ? 'unofficial' : 'official'}/parts/${e.part}.dat`;
  const license = hdr.license.replace(/\s*:\s*see CAreadme\.txt/i, '').replace(/^Licensed under\s*/i, '');
  // Smooth the faceted/traced polylines into Bezier curves (keeps real corners sharp).
  // Opt out per entry with "smooth": false (e.g. deliberately pixelated shapes).
  const doSmooth = e.smooth !== false;
  const size = Math.max(r.widthMm, r.heightMm);
  const sOpts = {
    tol: Math.min(0.3, Math.max(0.04, size * 0.002)),
    cornerDeg: e.cornerDeg ?? 40,
    windowMm: 0.35,
    stepMm: Math.max(0.12, size / 300),
    iters: 12,
  };
  let outlineD, cutoutDs, holes = r.holes, w = r.widthMm, h = r.heightMm;
  if (doSmooth) {
    const ds = [r.outline, ...r.cutouts].map((p) => smoothClosed(p, sOpts).d);
    // re-normalise origin to the smoothed outline's bbox
    const b = bbox(flattenPath(ds[0], { steps: 32 })[0]);
    const mv = (d) => svgpath(d).translate(-b.x0, -b.y0).round(3).toString();
    [outlineD, ...cutoutDs] = ds.map(mv);
    holes = r.holes.map((c) => ({ cx: c.cx - b.x0, cy: c.cy - b.y0, r: c.r }));
    w = b.w; h = b.h;
  } else {
    outlineD = polyToPathD(r.outline);
    cutoutDs = r.cutouts.map(polyToPathD);
  }
  const polys = [outlineD, ...cutoutDs].map((d) => flattenPath(d, { steps: 16 })[0]);
  const modified = [
    `Flat (unformed) LDraw geometry projected onto its plane (${r.plane}), converted LDU -> mm (1 LDU = 0.4 mm)`,
    `rotated ${e.rotate ?? 0} deg so the attachment edge is at the top`,
    `outline traced from a ${r.res} px/mm raster of the faces and simplified (tolerance 0.03 mm)`,
    doSmooth
      ? `facets smoothed into cubic Bezier curves (tools/catalog/smooth.mjs: corners > ${sOpts.cornerDeg} deg kept sharp, fit tolerance ${fmt(sOpts.tol)} mm)`
      : 'kept as straight segments (deliberately angular shape)',
    'near-circular holes replaced by fitted circles',
  ].join('; ');
  return {
    w, h,
    outlineD,
    holes,
    cutouts: cutoutDs,
    polys,
    source: {
      url,
      author: hdr.author + (editors.length ? `; edits by ${editors.join(', ')}` : '') + '; LDraw.org Parts Library',
      license,
      licenseUrl: LDRAW_LICENSE_URL,
      retrieved: RETRIEVED,
      ldrawPart: `${e.part}.dat`,
      ldrawTitle: hdr.title,
      ldrawStatus: unofficial ? 'unofficial (Parts Tracker, not yet certified)' : hdr.ldrawOrg,
      ldrawKeywords: hdr.keywords || undefined,
      contributorAgreement: LDRAW_CA_URL,
    },
    modified,
  };
}

function buildSvg(e) {
  const s = fs.readFileSync(path.join(REPO, e.src), 'utf8');
  // These Inkscape files have a single layer <g transform="translate(..)"> wrapping the paths.
  const gT = (s.match(/<g[^>]*\stransform="([^"]+)"/) || [])[1] || '';
  const ds = [...s.matchAll(/<path\b[^>]*?\sd="([^"]+)"/g)].map((m) => m[1]);
  const subs = ds.flatMap(splitSubpaths).map((d) => svgpath(d).transform(gT).abs().toString());
  const info = subs.map((d) => {
    const pts = flattenPath(d)[0];
    const b = bbox(pts);
    return { d, pts, b, area: Math.abs(polygonArea(pts)) };
  }).sort((a, b) => b.area - a.area);
  const outer = info[0];
  let inner = info.slice(1);
  // scale
  let k = 1;
  if (e.scale === 'holePitch8') {
    const big = inner.slice(0, 4).map((h) => ({ cx: (h.b.x0 + h.b.x1) / 2 })).sort((a, b) => a.cx - b.cx);
    if (big.length !== 4) throw new Error(`${e.id}: expected 4 attachment holes`);
    const pitch = (big[3].cx - big[0].cx) / 3;
    k = 8 / pitch;
  } else if (typeof e.scale === 'number') k = e.scale;
  const minHole = e.minHoleMm2 ?? 0.2;
  inner = inner.filter((h) => h.area * k * k >= minHole);
  const x0 = outer.b.x0, y0 = outer.b.y0;
  const tf = (d) => svgpath(d).translate(-x0, -y0).scale(k).round(4).toString();
  const holes = [], cutouts = [];
  for (const h of inner) {
    const cx = (h.b.x0 + h.b.x1) / 2, cy = (h.b.y0 + h.b.y1) / 2, r = Math.sqrt(h.area / Math.PI);
    const dev = Math.max(...h.pts.map(([x, y]) => Math.abs(Math.hypot(x - cx, y - cy) - r)));
    if (dev <= r * 0.15) holes.push({ cx: (cx - x0) * k, cy: (cy - y0) * k, r: r * k });
    else cutouts.push(tf(h.d));
  }
  let outlineD = tf(outer.d);
  if (!/[zZ]\s*$/.test(outlineD)) outlineD += ' Z';
  const w = outer.b.w * k, h = outer.b.h * k;
  const polys = [flattenPath(outlineD)[0], ...cutouts.map((d) => flattenPath(d)[0])];
  const modified = [
    'Normalised to the catalogue format: fill removed, red 0.1 mm cut stroke, origin moved to the outline bounding box',
    k !== 1 ? `uniformly scaled x${k.toFixed(5)} from the source file (${fmt(outer.b.w)} x ${fmt(outer.b.h)} -> ${fmt(w)} x ${fmt(h)} mm)` : 'kept at source scale (1:1)',
    'circular holes replaced by fitted circles',
    inner.length < info.length - 1 ? `${info.length - 1 - inner.length} scan speck(s) removed` : null,
  ].filter(Boolean).join('; ');
  return {
    w, h, outlineD, holes, cutouts, polys,
    source: { url: e.sourceUrl, author: e.author, license: e.license, licenseUrl: e.licenseUrl, retrieved: RETRIEVED, originalFile: e.src },
    modified,
  };
}

fs.mkdirSync(OUT, { recursive: true });
const prevCatalog = fs.existsSync(path.join(OUT, 'catalog.json')) ? JSON.parse(fs.readFileSync(path.join(OUT, 'catalog.json'), 'utf8')) : [];
const catalog = [];
const ids = new Set();
for (const e of manifest.entries) {
  if (ids.has(e.id)) throw new Error('duplicate id ' + e.id);
  ids.add(e.id);
  const file = `${e.id}.svg`;
  if (only && !only.includes(e.id)) {
    const prev = prevCatalog.find((c) => c.id === e.id);
    if (prev) { catalog.push(prev); continue; }
  }
  const r = e.kind === 'ldraw' ? buildLdraw(e) : buildSvg(e);
  // stable, readable hole order: top-to-bottom, then left-to-right (0.5 mm row tolerance)
  r.holes.sort((a, b) => (Math.abs(a.cy - b.cy) > 0.5 ? a.cy - b.cy : a.cx - b.cx));
  const header = [
    'Brick Cloth Studio - community outline catalogue',
    `Name: ${e.name}`,
    `ID: ${e.id}`,
    `Category: ${e.category}`,
    `Size: ${fmt(r.w)} x ${fmt(r.h)} mm`,
    `Source: ${r.source.url}`,
    `Author: ${r.source.author}`,
    `License: ${r.source.license} (${r.source.licenseUrl})`,
    `Retrieved: ${r.source.retrieved}`,
    `Modifications: ${r.modified}`,
    ...(e.notes ? [`Notes: ${e.notes}`] : []),
    'LEGO(R) is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this file.',
  ];
  fs.writeFileSync(path.join(OUT, file), svgDoc({ id: e.id, name: e.name, w: r.w, h: r.h, outlineD: r.outlineD, holes: r.holes, cutouts: r.cutouts, header }));
  if (previewDir) {
    fs.mkdirSync(previewDir, { recursive: true });
    fs.writeFileSync(path.join(previewDir, `${e.id}.png`), rasterPng(r.polys, { scale: r.w > 120 ? 3 : 8, circles: r.holes }));
  }
  const round = (n) => Math.round(n * 1000) / 1000;
  catalog.push({
    id: e.id,
    name: e.name,
    category: e.category,
    file,
    widthMm: round(r.w),
    heightMm: round(r.h),
    holes: r.holes.map((c) => ({ cx: round(c.cx), cy: round(c.cy), r: round(c.r) })),
    cutouts: r.cutouts.length,
    source: r.source,
    modified: r.modified,
    notes: [e.notes, e.unofficial ? 'Derived from an UNOFFICIAL LDraw part (Parts Tracker); geometry may still change before certification.' : null].filter(Boolean).join(' ') || undefined,
  });
  console.log(`${e.id.padEnd(44)} ${fmt(r.w).padStart(8)} x ${fmt(r.h).padEnd(8)} holes=${r.holes.length} cutouts=${r.cutouts.length}`);
}
fs.writeFileSync(path.join(OUT, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
console.log(`wrote ${catalog.length} entries to ${path.relative(REPO, OUT)}/catalog.json`);

// Regenerate the attribution table in community-scans/catalog/README.md (between markers).
const readmePath = path.join(OUT, 'README.md');
if (fs.existsSync(readmePath)) {
  const md = (s) => String(s).replace(/\|/g, '\\|');
  const rows = catalog.map((c) => {
    const lic = c.source.licenseUrl.startsWith('http') ? `[${md(c.source.license)}](${c.source.licenseUrl})` : `${md(c.source.license)} ([LICENSE](${c.source.licenseUrl}))`;
    const status = /unofficial/i.test(c.source.ldrawStatus ?? '') ? ' (unofficial)' : '';
    return `| [${md(c.name)}](${c.file}) | ${c.category} | ${c.widthMm.toFixed(1)} x ${c.heightMm.toFixed(1)} | ${c.holes.length}${c.cutouts ? ` + ${c.cutouts} cutout${c.cutouts > 1 ? 's' : ''}` : ''} | [${md(c.source.ldrawPart ?? c.source.originalFile)}](${c.source.url})${status} | ${md(c.source.author)} | ${lic} |`;
  });
  const table = ['| Design | Category | Size (mm, W x H) | Holes | Source | Author | Licence |', '|---|---|---|---|---|---|---|', ...rows].join('\n');
  const readme = fs.readFileSync(readmePath, 'utf8');
  const next = readme.replace(/(<!-- BEGIN ATTRIBUTION[^>]*-->)[\s\S]*?(<!-- END ATTRIBUTION -->)/, `$1\n${table}\n$2`);
  if (next !== readme) { fs.writeFileSync(readmePath, next); console.log('updated attribution table in README.md'); }
}
