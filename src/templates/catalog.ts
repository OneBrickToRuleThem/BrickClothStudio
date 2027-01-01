/**
 * CatalogTemplate — renders a community catalogue outline as a pattern.
 *
 * - Outline + decorative cutouts scale with width/length (non-uniform allowed).
 * - Hole *positions* scale, hole *sizes* do not: a 2× cape still needs a
 *   5.3mm neck hole. Cape/skirt attachment holes follow the Attachment Hole
 *   settings (minifig/minidoll/override); small or non-attachment holes
 *   (sails, wings, Friends capes, pin holes) keep their native radius.
 * - Optional horizontal mirror (e.g. left/right dragon wings).
 */
import svgpath from 'svgpath';
import { Template, TemplateParams, generateAttachmentHole } from './base';
import { circlePath } from '../geometry/primitives';
import { CatalogShape, catalogAttribution } from '../catalog';

/** Holes at least this big on capes/skirts are treated as neck/waist attachment holes */
const ATTACHMENT_MIN_R = 2.2;
const ATTACHMENT_ELEMENTS = new Set(['cape', 'kama']);

export class CatalogTemplate extends Template {
  constructor(private shape: CatalogShape) {
    super();
  }

  private transform(d: string, params: TemplateParams): string {
    const sx = params.width / this.shape.widthMm;
    const sy = params.length / this.shape.heightMm;
    let p = svgpath(d).scale(sx, sy);
    if (params.catalogMirror) p = p.scale(-1, 1).translate(params.width, 0);
    return p.round(3).toString();
  }

  private holeX(cx: number, params: TemplateParams): number {
    const x = cx * (params.width / this.shape.widthMm);
    return params.catalogMirror ? params.width - x : x;
  }

  generateCutPath(params: TemplateParams): string {
    return this.transform(this.shape.outline, params);
  }

  generateCutPaths(params: TemplateParams): string[] {
    const paths = [this.generateCutPath(params)];
    for (const c of this.shape.cutouts) paths.push(this.transform(c, params));
    const sy = params.length / this.shape.heightMm;
    const useAttachment = ATTACHMENT_ELEMENTS.has(this.shape.elementType);
    const attachR = (params.holeRadius as number) || 2.65;
    for (const h of this.shape.holes) {
      const x = this.holeX(h.cx, params);
      const y = h.cy * sy;
      if (useAttachment && h.r >= ATTACHMENT_MIN_R) {
        paths.push(generateAttachmentHole(x, y, attachR, 0, 0, false, params));
      } else {
        paths.push(circlePath(x, y, h.r));
      }
    }
    return paths;
  }

  generateScorePaths(_params: TemplateParams): string[] { return []; }
  generateEngravePaths(_params: TemplateParams): string[] { return []; }

  export(id: string, name: string, elementType: string, variantName: string, params: TemplateParams) {
    const p = {
      ...params,
      width: params.width || this.shape.widthMm,
      length: params.length || this.shape.heightMm,
    };
    const out = super.export(id, name, elementType, variantName, p);
    out.metadata.attribution = catalogAttribution(this.shape);
    return out;
  }
}
