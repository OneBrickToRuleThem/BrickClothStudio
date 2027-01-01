import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import ParameterPanel from '../components/ParameterPanel';
import { useEditorStore } from '../store/editor';
import { getDimensionRange, SAIL_MAX_MM, SAIL_MIN_MM } from '../utils/dimensions';

function setupSail() {
  const s = useEditorStore.getState();
  s.setElementType('sail' as never);
  s.setTemplateVariant('square-sail' as never);
}

/**
 * Simulate select-all + typing one keystroke at a time, then blurring.
 * Each keystroke appends to whatever the (controlled) input shows *after*
 * React re-renders — so a clamp-on-keystroke bug shows up like it does in
 * a real browser ("4" → "20.0" → "20.05"...).
 */
function typeInto(input: HTMLInputElement, text: string) {
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: '' } });
  for (const ch of text) {
    fireEvent.change(input, { target: { value: input.value + ch } });
  }
  fireEvent.blur(input);
}

function dimensionInput(label: 'Length' | 'Width'): HTMLInputElement {
  const span = screen.getByText(`${label} (mm)`);
  return within(span.closest('label')!).getByRole('spinbutton') as HTMLInputElement;
}

describe('sail dimension ranges', () => {
  beforeEach(setupSail);

  it('sail range is much larger than the old 20–80mm', () => {
    expect(getDimensionRange('sail', 'square-sail', 'length')).toEqual({ min: SAIL_MIN_MM, max: SAIL_MAX_MM });
    expect(getDimensionRange('sail', 'square-sail', 'width').max).toBe(256);
    expect(getDimensionRange('wings', 'custom-wing', 'width').max).toBe(256);
    // non-sail elements unchanged
    expect(getDimensionRange('cape', 'standard', 'length')).toEqual({ min: 20, max: 80 });
    expect(getDimensionRange('flag', 'custom-flag', 'length')).toEqual({ min: 15, max: 160 });
  });

  it('range slider max reflects the sail range', () => {
    render(<ParameterPanel />);
    const sliders = screen.getAllByRole('slider') as HTMLInputElement[];
    expect(sliders.some(s => s.max === '256')).toBe(true);
  });

  it('can type a value above 20mm (no clamp-on-keystroke)', () => {
    render(<ParameterPanel />);
    typeInto(dimensionInput('Length'), '45');
    expect(useEditorStore.getState().parameters.length).toBe(45);
    typeInto(dimensionInput('Width'), '120');
    expect(useEditorStore.getState().parameters.width).toBe(120);
  });

  it('clamps out-of-range values on blur', () => {
    render(<ParameterPanel />);
    typeInto(dimensionInput('Length'), '999');
    expect(useEditorStore.getState().parameters.length).toBe(SAIL_MAX_MM);
    typeInto(dimensionInput('Length'), '3');
    expect(useEditorStore.getState().parameters.length).toBe(SAIL_MIN_MM);
  });

  it('stud sizing can go past 10 studs (80mm)', () => {
    render(<ParameterPanel />);
    const label = screen.getByText('Width (studs)');
    const input = label.parentElement!.querySelector('input') as HTMLInputElement;
    typeInto(input, '20');
    expect(useEditorStore.getState().parameters.width).toBe(160);
  });
});
