# tools/catalog: outline catalogue build scripts

These scripts generate `community-scans/catalog/` (normalised SVGs, `catalog.json` and the attribution table in its README). They are plain Node ESM with no extra dependencies; they only use `svgpath`, which is already a dependency of the app. They live here rather than in `scripts/` because `scripts/` is gitignored.

| File | Purpose |
|---|---|
| `manifest.json` | **Input.** One entry per catalogue design: id, name, category, plus either an LDraw part number + rotation, or a source SVG + licence + scale rule |
| `build-catalog.mjs` | Builds every manifest entry and writes `community-scans/catalog/*.svg`, `catalog.json`, and the attribution table in the catalogue README |
| `ldraw-to-outline.mjs` | Library + CLI that turns a flat LDraw sheet-fabric part into a 2D mm outline with holes |
| `smooth.mjs` | Polyline → smooth Bézier path: corner detection, Taubin smoothing between corners, Schneider cubic fitting |
| `lib.mjs` | Geometry helpers: path flattening (via svgpath), bbox, polygon area, RDP simplification, path formatting, and a tiny dependency-free PNG rasteriser for previews |
| `sources/brick-capes-svg-standard-cape.svg` | Verbatim copy of `Capes/standard-cape.svg` from [OneBrickToRuleThem/brick-capes-svg](https://github.com/OneBrickToRuleThem/brick-capes-svg) (same author as this repo), used as build input |

## Rebuilding

```bash
# 1. Get the LDraw libraries (CC BY 4.0). Do NOT commit them.
mkdir -p /tmp/ldrawlib /tmp/ldrawunf
curl -L -o /tmp/complete.zip  https://library.ldraw.org/library/updates/complete.zip
curl -L -o /tmp/ldrawunf.zip  https://library.ldraw.org/library/unofficial/ldrawunf.zip
unzip -q /tmp/complete.zip -d /tmp/ldrawlib      # -> /tmp/ldrawlib/ldraw/{parts,p}
unzip -q /tmp/ldrawunf.zip -d /tmp/ldrawunf      # -> /tmp/ldrawunf/{parts,p}

# 2. Build (unofficial root first so Parts Tracker files win)
node tools/catalog/build-catalog.mjs --ldraw /tmp/ldrawunf --ldraw /tmp/ldrawlib/ldraw \
     [--preview /some/dir]   # optional greyscale PNG previews with a 10 mm grid
     [--only id1,id2]        # rebuild only these ids, keep the rest from catalog.json

# 3. Verify
npx vitest run src/test/catalog.test.ts
```

Single part, for exploration:

```bash
node tools/catalog/ldraw-to-outline.mjs --ldraw /tmp/ldrawunf --ldraw /tmp/ldrawlib/ldraw --part 50231 --rotate 180
```

## How the LDraw → outline conversion works

LDraw models unformed cloth parts (`!CATEGORY Minifig Neckwear`, `Sheet Fabric`, and sails/skirts) as a thin flat sheet, so their silhouette is the real cut shape.

1. **Parse** the `.dat` file recursively, including sub-parts and primitives such as `4-4disc`. The LDraw 4x4 transforms are applied, and every triangle and quad is collected.
2. **Detect the plane** as the axis with the smallest extent. The thickness is reported, and anything thick or formed was rejected by hand (see the "Not included" section of the catalogue README).
3. **Project** onto the other two axes at **1 LDU = 0.4 mm** (LDraw standard: 1 stud = 20 LDU = 8 mm). Then rotate or flip as the manifest says. Capes and skirts use 180° so the neck or waist is at the top.
4. **Rasterise** all faces at 40 px/mm. Parts over 200 mm drop to 32–36 px/mm so the raster stays ≤ 8000 px. The pixel boundary loops are traced ("crack following"), steps are removed (edge midpoints + 3-tap smoothing), and RDP simplification is applied at 0.03 mm. The resulting error is below 0.05 mm, which is far under fabric/cutter tolerance.
5. **Classify loops.** The largest loop is the outline. An inner loop is a hole `<circle>` if its radius deviates from the fitted circle by ≤ 15 % (centre = bbox centre, radius = area-equivalent). Otherwise it is a `<path class="cutout">`.

6. **Smooth** (`smooth.mjs`). LDraw cloth is faceted triangles, so the raw outline is a choppy polyline. Each outline and cutout is split at real corners: a vertex turning > 40° (`cornerDeg`) whose turn stays concentrated when the measuring window shrinks, so tight smooth arcs like keyholes are not mistaken for corners. Runs between corners are resampled and Taubin-smoothed with their ends pinned. Straight runs become `L` segments and the rest are fitted with cubic Béziers (Schneider), using tolerance ≈ 0.2 % of the part size, clamped to 0.04–0.3 mm and tightened for small features. The origin is then re-normalised to the curve's bbox. To opt out per entry, set `"smooth": false` (used for the deliberately pixelated u9490) or tune `"cornerDeg"`.

Thin slits that LDraw models as narrow gaps survive at 40 px/mm. For example, the centre slit from the neck to the keyhole of 50231 becomes part of the outline, as a ~0.03 mm wide notch (the cutter just cuts it twice).

## SVG sources (`kind: "svg"`)

The script reads `<path d>` from the source file together with the layer `<g transform>`. It splits the path into subpaths and keeps the original Bézier curves. The largest-area subpath becomes the outline. The other subpaths become holes or cutouts. Subpaths smaller than `minHoleMm2` after scaling are dropped as scan specks. `scale` can be:

- a number (uniform factor), or
- `"holePitch8"`: scale so that the mean centre-to-centre pitch of the four largest holes is 8.0 mm (one stud). This is used for the tuxedo scans, which were not drawn at 1:1. The factor is written into the entry's `modified` field.

## Adding an entry

Add an object to `manifest.json` with an `id` of the form `<category>-<source>-<slug>` (the file name is `<id>.svg`). Re-run the build, check the preview, run the test, and commit the regenerated files. Never add a source whose licence is not clearly redistributable.
