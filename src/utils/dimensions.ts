/**
 * Length/width limits for the Dimensions sliders.
 */
import { LEGO_GRID_SIZE } from './constants';

// Sail / custom-wing size limits. Stud sizing inputs share these.
export const SAIL_MIN_STUDS = 2;
export const SAIL_MAX_STUDS = 32;
export const SAIL_MIN_MM = SAIL_MIN_STUDS * LEGO_GRID_SIZE; // 16mm
export const SAIL_MAX_MM = SAIL_MAX_STUDS * LEGO_GRID_SIZE; // 256mm

/** Length/width slider range (mm) for an element type. */
export function getDimensionRange(
  elementType: string,
  templateVariant: string,
  axis: 'length' | 'width',
): { min: number; max: number } {
  if (elementType === 'sail' || (elementType === 'wings' && templateVariant === 'custom-wing')) {
    return { min: SAIL_MIN_MM, max: SAIL_MAX_MM };
  }
  if (elementType === 'flag') return axis === 'length' ? { min: 15, max: 160 } : { min: 10, max: 60 };
  if (elementType === 'mantle') return { min: 20, max: 60 };
  return { min: 20, max: 80 };
}
