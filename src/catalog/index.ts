/**
 * Community outline catalogue → app shape registry.
 *
 * Every entry in community-scans/catalog/catalog.json becomes a selectable
 * variant of the matching element type, with templateVariant `catalog:<id>`.
 * The SVGs are bundled at build time with import.meta.glob, so adding a new
 * design to the catalogue (tools/catalog/manifest.json → build-catalog.mjs)
 * makes it show up in the app with no code changes.
 */
import catalogJson from '../../community-scans/catalog/catalog.json';
import type { ElementType } from '../utils/types';

const svgFiles = import.meta.glob('../../community-scans/catalog/*.svg', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export const CATALOG_PREFIX = 'catalog:';

export interface CatalogHole { cx: number; cy: number; r: number }

export interface CatalogShape {
  id: string;
  /** templateVariant value used by the editor */
  variant: `catalog:${string}`;
  name: string;
  /** Short label for the variant picker */
  shortName: string;
  category: string;
  elementType: ElementType;
  widthMm: number;
  heightMm: number;
  /** Outline path, absolute mm coordinates (M/L/C/Z) */
  outline: string;
  /** Decorative interior cutouts, absolute mm coordinates */
  cutouts: string[];
  holes: CatalogHole[];
  notes?: string;
  source: {
    url: string;
    author: string;
    license: string;
    licenseUrl: string;
    unofficial: boolean;
  };
}

/** Catalogue category → editor element type */
const CATEGORY_TO_ELEMENT: Record<string, ElementType> = {
  cape: 'cape',
  cloak: 'cape',
  skirt: 'kama',
  kama: 'kama',
  sail: 'sail',
  wings: 'wings',
  flag: 'flag',
};

interface RawEntry {
  id: string;
  name: string;
  category: string;
  file: string;
  widthMm: number;
  heightMm: number;
  holes: CatalogHole[];
  notes?: string;
  source: { url: string; author: string; license: string; licenseUrl: string; ldrawStatus?: string };
}

/** "Scalloped Cape, 5 Points (LEGO 56630, Batman)" → "Scalloped Cape, 5 Points" */
function shortNameOf(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, '').trim() || name;
}

function parseSvg(svg: string): { outline: string; cutouts: string[] } {
  const paths = [...svg.matchAll(/<path\b([^>]*)>/g)].map(m => m[1]);
  let outline = '';
  const cutouts: string[] = [];
  for (const attrs of paths) {
    const d = /\sd="([^"]+)"/.exec(attrs)?.[1];
    if (!d) continue;
    if (/id="outline"/.test(attrs) || /class="outline"/.test(attrs)) outline = d;
    else if (/class="cutout"/.test(attrs)) cutouts.push(d);
  }
  return { outline, cutouts };
}

function buildShapes(): CatalogShape[] {
  const byFile = new Map<string, string>();
  for (const [path, raw] of Object.entries(svgFiles)) {
    byFile.set(path.split('/').pop()!, raw);
  }
  const shapes: CatalogShape[] = [];
  for (const e of catalogJson as RawEntry[]) {
    const elementType = CATEGORY_TO_ELEMENT[e.category];
    const svg = byFile.get(e.file);
    if (!elementType || !svg) continue;
    const { outline, cutouts } = parseSvg(svg);
    if (!outline) continue;
    shapes.push({
      id: e.id,
      variant: `${CATALOG_PREFIX}${e.id}`,
      name: e.name,
      shortName: shortNameOf(e.name),
      category: e.category,
      elementType,
      widthMm: e.widthMm,
      heightMm: e.heightMm,
      outline,
      cutouts,
      holes: e.holes,
      notes: e.notes,
      source: {
        url: e.source.url,
        author: e.source.author,
        license: e.source.license,
        licenseUrl: e.source.licenseUrl,
        unofficial: /unofficial/i.test(e.notes || '') || /parts tracker/i.test(e.source.ldrawStatus || ''),
      },
    });
  }
  return shapes;
}

export const CATALOG_SHAPES: readonly CatalogShape[] = buildShapes();

const BY_VARIANT = new Map(CATALOG_SHAPES.map(s => [s.variant as string, s]));

export function isCatalogVariant(variant: string | undefined | null): variant is `catalog:${string}` {
  return !!variant && variant.startsWith(CATALOG_PREFIX);
}

export function getCatalogShape(variant: string | undefined | null): CatalogShape | undefined {
  return variant ? BY_VARIANT.get(variant) : undefined;
}

export function getCatalogShapesFor(elementType: ElementType): CatalogShape[] {
  return CATALOG_SHAPES.filter(s => s.elementType === elementType);
}

/** One-line credit suitable for UI and SVG export comments. */
export function catalogAttribution(shape: CatalogShape): string {
  return `"${shape.name}" — ${shape.source.author} — ${shape.source.license} (${shape.source.licenseUrl}) — source: ${shape.source.url} — modified: flattened, traced and scaled by Brick Cloth Studio`;
}
