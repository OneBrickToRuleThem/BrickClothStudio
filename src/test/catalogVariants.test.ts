/**
 * Community catalogue → app variants.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import svgpath from 'svgpath';
import catalog from '../../community-scans/catalog/catalog.json';
import { CATALOG_SHAPES, getCatalogShape, getCatalogShapesFor, isCatalogVariant } from '../catalog';
import { generatePattern } from '../services/patternGenerator';
import { exportSinglePatternSVG } from '../export/svg';
import { useEditorStore } from '../store/editor';
import { getDimensionRange } from '../utils/dimensions';
import { HOLE_STANDARDS } from '../utils/constants';

/** Bbox of segment end points (curve control points can legitimately overshoot) */
function bbox(d: string) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  svgpath(d).abs().iterate((seg) => {
    if (seg.length < 3) return; // Z
    const x = seg[seg.length - 2] as number, y = seg[seg.length - 1] as number;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  });
  return { minX, minY, maxX, maxY };
}

/** Radius of a circlePath hole (M cx-r,cy A r r ...) */
const holeR = (d: string) => {
  const m = /A\s*([\d.]+)/.exec(d);
  if (!m) throw new Error('not a circle: ' + d.slice(0, 40));
  return parseFloat(m[1]);
};

const paramsFor = (shape: (typeof CATALOG_SHAPES)[number], extra: Record<string, number | string | boolean> = {}) => ({
  width: shape.widthMm, length: shape.heightMm, holeRadius: HOLE_STANDARDS.minifigure.radius, ...extra,
});

describe('catalogue shapes registry', () => {
  it('loads every catalogue entry', () => {
    expect(CATALOG_SHAPES.length).toBe((catalog as unknown[]).length);
    expect(CATALOG_SHAPES.length).toBeGreaterThanOrEqual(36);
  });

  it('maps categories onto element types', () => {
    expect(getCatalogShapesFor('cape').length).toBe(16); // 15 capes + 1 cloak
    expect(getCatalogShapesFor('kama').length).toBe(9);  // 7 skirts + 2 kama
    expect(getCatalogShapesFor('sail').length).toBe(10);
    expect(getCatalogShapesFor('wings').length).toBe(1);
  });

  it('variant ids round-trip', () => {
    for (const s of CATALOG_SHAPES) {
      expect(isCatalogVariant(s.variant)).toBe(true);
      expect(getCatalogShape(s.variant)).toBe(s);
    }
    expect(isCatalogVariant('standard')).toBe(false);
  });

  it('every shape has a credit', () => {
    for (const s of CATALOG_SHAPES) {
      expect(s.source.author).toBeTruthy();
      expect(s.source.license).toBeTruthy();
      expect(s.source.url).toMatch(/^https?:/);
    }
  });
});

describe.each(CATALOG_SHAPES.map(s => [s.id, s] as const))('catalogue pattern %s', (_id, shape) => {
  it('renders at real size inside its bounding box', () => {
    const p = generatePattern(shape.elementType, shape.variant, paramsFor(shape));
    expect(p.cutPaths.length).toBe(1 + shape.cutouts.length + shape.holes.length);
    const b = bbox(p.cutPaths[0]);
    expect(b.minX).toBeGreaterThan(-1);
    expect(b.minY).toBeGreaterThan(-1);
    expect(b.maxX).toBeLessThan(shape.widthMm + 1);
    expect(b.maxY).toBeLessThan(shape.heightMm + 1);
    expect(p.metadata.attribution).toContain(shape.source.license);
  });

  it('scales the outline with width/length', () => {
    const n = bbox(generatePattern(shape.elementType, shape.variant, paramsFor(shape)).cutPaths[0]);
    const p = generatePattern(shape.elementType, shape.variant, paramsFor(shape, { width: shape.widthMm * 2, length: shape.heightMm * 1.5 }));
    const b = bbox(p.cutPaths[0]);
    expect(b.maxX - b.minX).toBeCloseTo((n.maxX - n.minX) * 2, 1);
    expect(b.maxY - b.minY).toBeCloseTo((n.maxY - n.minY) * 1.5, 1);
  });

  it('dimension range includes its real size', () => {
    for (const axis of ['width', 'length'] as const) {
      const r = getDimensionRange(shape.elementType, shape.variant, axis);
      const native = axis === 'width' ? shape.widthMm : shape.heightMm;
      expect(r.min).toBeLessThanOrEqual(native);
      expect(r.max).toBeGreaterThanOrEqual(native);
    }
  });
});

describe('catalogue hole handling', () => {
  const cape = getCatalogShape('catalog:cape-ldraw-50231-standard')!;
  const sail = getCatalogShape('catalog:sail-ldraw-64991-28x17-trapezoid')!;

  it('cape attachment holes use the selected hole standard and do not scale', () => {
    for (const scale of [1, 2]) {
      const p = generatePattern('cape', cape.variant, paramsFor(cape, { width: cape.widthMm * scale, length: cape.heightMm * scale }));
      const holes = p.cutPaths.slice(1);
      expect(holes.length).toBe(2);
      for (const h of holes) expect(holeR(h)).toBeCloseTo(HOLE_STANDARDS.minifigure.radius, 2);
    }
    const mini = generatePattern('cape', cape.variant, paramsFor(cape, { holeRadius: HOLE_STANDARDS.minidoll.radius }));
    expect(holeR(mini.cutPaths[1])).toBeCloseTo(HOLE_STANDARDS.minidoll.radius, 2);
  });

  it('sail holes keep their native radius when scaled', () => {
    const p = generatePattern('sail', sail.variant, paramsFor(sail, { width: 100, length: 60 }));
    const holes = p.cutPaths.slice(1);
    expect(holes.length).toBe(sail.holes.length);
    holes.forEach((h, i) => expect(holeR(h)).toBeCloseTo(sail.holes[i].r, 2));
  });

  it('mirror flips the outline left-right', () => {
    const asym = getCatalogShape('catalog:cape-ldraw-103435-asymmetric-4-points')!;
    const a = generatePattern('cape', asym.variant, paramsFor(asym));
    const m = generatePattern('cape', asym.variant, paramsFor(asym, { catalogMirror: true }));
    expect(m.cutPaths[0]).not.toBe(a.cutPaths[0]);
    const ba = bbox(a.cutPaths[0]), bm = bbox(m.cutPaths[0]);
    expect(bm.minX).toBeCloseTo(asym.widthMm - ba.maxX, 1);
    expect(bm.maxX).toBeCloseTo(asym.widthMm - ba.minX, 1);
  });
});

describe('catalogue export + editor integration', () => {
  beforeEach(() => {
    useEditorStore.getState().switchElement('cape', 'standard');
  });

  it('exported SVG carries the shape credit', () => {
    const shape = getCatalogShape('catalog:cape-ldraw-56630-scalloped-5')!;
    const p = generatePattern('cape', shape.variant, paramsFor(shape));
    const svg = exportSinglePatternSVG(p);
    expect(svg).toContain('Shape credit:');
    expect(svg).toContain('CC BY 4.0');
    // must stay a valid XML comment
    const comment = /<!-- Shape credit:([\s\S]*?)-->/.exec(svg)![1];
    expect(comment).not.toContain('--');
  });

  it('selecting a catalogue variant loads its real size', () => {
    const shape = getCatalogShape('catalog:cloak-ldraw-106700-robe-13l')!;
    useEditorStore.getState().switchVariant(shape.variant);
    const { parameters, templateVariant } = useEditorStore.getState();
    expect(templateVariant).toBe(shape.variant);
    expect(parameters.width).toBeCloseTo(shape.widthMm, 0);
    expect(parameters.length).toBeCloseTo(shape.heightMm, 0);
  });
});
