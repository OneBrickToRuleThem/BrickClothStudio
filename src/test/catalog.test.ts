/**
 * Community outline catalogue integrity tests.
 *
 * Checks every entry in community-scans/catalog/catalog.json:
 *  - the referenced SVG exists and parses as SVG
 *  - width/height are in mm and match the viewBox and the JSON dimensions
 *  - exactly one closed, single-subpath outline (<path id="outline">) on the red cut layer
 *  - holes are red circles matching the JSON hole list
 *  - licence / source / attribution metadata is present (JSON and SVG comment header)
 *
 * Files are loaded with Vite's import.meta.glob so no Node typings are needed.
 */
import { describe, it, expect } from 'vitest';
import catalog from '../../community-scans/catalog/catalog.json';

const svgFiles = import.meta.glob('../../community-scans/catalog/*.svg', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

interface Hole { cx: number; cy: number; r: number }
interface Entry {
  id: string;
  name: string;
  category: string;
  file: string;
  widthMm: number;
  heightMm: number;
  holes: Hole[];
  cutouts?: number;
  source: { url: string; author: string; license: string; licenseUrl: string; retrieved: string };
  modified: string;
  notes?: string;
}

const entries = catalog as Entry[];
const CATEGORIES = ['cape', 'cloak', 'skirt', 'kama', 'flag', 'sail', 'wings'];
// Licences we accept for redistribution in this repo (see community-scans/catalog/README.md)
const ALLOWED_LICENSE = /CC BY 4\.0|CC0|Public Domain|CC BY(-NC)?(-SA)? [0-9.]+|MIT|BrickClothStudio Non-Commercial License|explicit permission/i;

const svgFor = (file: string): string | undefined => svgFiles[`../../community-scans/catalog/${file}`];
const parse = (src: string) => new DOMParser().parseFromString(src, 'image/svg+xml');
const near = (a: number, b: number, tol = 0.002) => Math.abs(a - b) <= tol;

describe('community outline catalogue', () => {
  it('has at least 10 designs with unique ids and files', () => {
    expect(entries.length).toBeGreaterThanOrEqual(10);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
    expect(new Set(entries.map((e) => e.file)).size).toBe(entries.length);
  });

  it('has no orphan SVG files without a catalog entry', () => {
    const listed = new Set(entries.map((e) => e.file));
    const orphans = Object.keys(svgFiles)
      .map((k) => k.split('/').pop()!)
      .filter((f) => !listed.has(f));
    expect(orphans).toEqual([]);
  });

  describe.each(entries.map((e) => [e.id, e] as const))('%s', (_id, e) => {
    it('has complete metadata and an allowed licence', () => {
      expect(e.name).toBeTruthy();
      expect(CATEGORIES).toContain(e.category);
      expect(e.file).toBe(`${e.id}.svg`);
      expect(e.file.startsWith(`${e.category}-`)).toBe(true);
      expect(e.source.url).toMatch(/^https:\/\//);
      expect(e.source.author).toBeTruthy();
      expect(e.source.license).toMatch(ALLOWED_LICENSE);
      expect(e.source.licenseUrl).toBeTruthy();
      expect(e.source.retrieved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(typeof e.modified).toBe('string');
      expect(Array.isArray(e.holes)).toBe(true);
    });

    it('has realistic dimensions (5-300 mm)', () => {
      for (const v of [e.widthMm, e.heightMm]) {
        expect(v).toBeGreaterThan(5);
        expect(v).toBeLessThan(300);
      }
    });

    it('SVG exists, uses mm units and a matching viewBox', () => {
      const src = svgFor(e.file);
      expect(src, `missing ${e.file}`).toBeDefined();
      const doc = parse(src!);
      const svg = doc.documentElement;
      expect(svg.nodeName).toBe('svg');
      expect(doc.getElementsByTagName('parsererror').length).toBe(0);
      const w = svg.getAttribute('width')!;
      const h = svg.getAttribute('height')!;
      expect(w).toMatch(/^[0-9.]+mm$/);
      expect(h).toMatch(/^[0-9.]+mm$/);
      const vb = svg.getAttribute('viewBox')!.trim().split(/[\s,]+/).map(Number);
      expect(vb).toHaveLength(4);
      expect(vb[0]).toBe(0);
      expect(vb[1]).toBe(0);
      expect(near(vb[2], parseFloat(w))).toBe(true);
      expect(near(vb[3], parseFloat(h))).toBe(true);
      expect(near(parseFloat(w), e.widthMm)).toBe(true);
      expect(near(parseFloat(h), e.heightMm)).toBe(true);
    });

    it('has exactly one closed outline path on the red cut layer', () => {
      const doc = parse(svgFor(e.file)!);
      const outlines = doc.querySelectorAll('path#outline');
      expect(outlines.length).toBe(1);
      const p = outlines[0];
      const d = p.getAttribute('d')!.trim();
      expect(d).toMatch(/^M/i);
      expect(d).toMatch(/[zZ]$/);
      expect((d.match(/[Mm]/g) ?? []).length).toBe(1); // single subpath
      expect(p.getAttribute('fill')).toBe('none');
      expect(p.getAttribute('stroke')?.toLowerCase()).toBe('#ff0000');
      expect(p.getAttribute('stroke-width')).toBe('0.1');
      // all other paths must be interior cutouts, also on the cut layer
      const others = Array.from(doc.querySelectorAll('path')).filter((x) => x !== p);
      expect(others.length).toBe(e.cutouts ?? 0);
      for (const o of others) {
        expect(o.getAttribute('class')).toBe('cutout');
        expect(o.getAttribute('stroke')?.toLowerCase()).toBe('#ff0000');
      }
    });

    it('holes are red circles that match catalog.json and sit inside the outline bbox', () => {
      const doc = parse(svgFor(e.file)!);
      const circles = Array.from(doc.querySelectorAll('circle'));
      expect(circles.length).toBe(e.holes.length);
      circles.forEach((c, i) => {
        expect(c.getAttribute('stroke')?.toLowerCase()).toBe('#ff0000');
        expect(c.getAttribute('fill')).toBe('none');
        const cx = Number(c.getAttribute('cx'));
        const cy = Number(c.getAttribute('cy'));
        const r = Number(c.getAttribute('r'));
        expect(near(cx, e.holes[i].cx)).toBe(true);
        expect(near(cy, e.holes[i].cy)).toBe(true);
        expect(near(r, e.holes[i].r)).toBe(true);
        expect(r).toBeGreaterThan(0.3);
        expect(cx - r).toBeGreaterThan(0);
        expect(cy - r).toBeGreaterThan(0);
        expect(cx + r).toBeLessThan(e.widthMm);
        expect(cy + r).toBeLessThan(e.heightMm);
      });
    });

    it('carries an attribution comment header', () => {
      const src = svgFor(e.file)!;
      const header = src.match(/<!--([\s\S]*?)-->/)?.[1] ?? '';
      expect(header).toContain(`Name: ${e.name}`);
      expect(header).toContain(`Source: ${e.source.url}`);
      expect(header).toMatch(/Author: \S/);
      expect(header).toMatch(/License: \S/);
      expect(header).toMatch(/Retrieved: \d{4}-\d{2}-\d{2}/);
      expect(header).toMatch(/Modifications: \S/);
    });
  });
});
