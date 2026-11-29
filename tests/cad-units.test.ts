import { describe, expect, it } from 'vitest';
import { decideDrawingUnit, defaultPrecision, formatDecimal } from '../cad/src/units';

describe('real units of a CAD drawing', () => {
  it('reads a survey drawn in metres whose header says millimetres as metres (the "2 mm" lot side)', () => {
    const d = decideDrawingUnit({ insunits: 4, textHeights: [0.5, 0.5, 0.3], extent: 36 });
    expect(d).toMatchObject({ unit: 'm', declared: 'mm', corrected: true });
    expect(d.reason).toContain('diz milímetros');
    expect(d.reason).toContain('metros');
  });

  it('fills in metres for a unitless site plan, and millimetres for a unitless building plan', () => {
    expect(decideDrawingUnit({ insunits: 0, textHeights: [2.5, 3], extent: 480 })).toMatchObject({ unit: 'm', corrected: true });
    expect(decideDrawingUnit({ insunits: 0, textHeights: [], extent: 20000 })).toMatchObject({ unit: 'mm', corrected: true });
    expect(decideDrawingUnit({ insunits: 0, textHeights: [15, 20], extent: 2000 })).toMatchObject({ unit: 'cm' });
  });

  it('keeps a header the geometry agrees with', () => {
    expect(decideDrawingUnit({ insunits: 4, textHeights: [250], extent: 36000 })).toMatchObject({ unit: 'mm', corrected: false });
    expect(decideDrawingUnit({ insunits: 6, textHeights: [0.5], extent: 36 })).toMatchObject({ unit: 'm', corrected: false });
    expect(decideDrawingUnit({ insunits: 5, textHeights: [15], extent: 1500 })).toMatchObject({ unit: 'cm', corrected: false });
  });

  it('corrects a metre header on a millimetre drawing', () => {
    expect(decideDrawingUnit({ insunits: 6, textHeights: [250, 180], extent: 20000 })).toMatchObject({ unit: 'mm', corrected: true });
  });

  it('changes nothing without evidence', () => {
    expect(decideDrawingUnit({ insunits: 0, textHeights: [], extent: 0 })).toMatchObject({ unit: 'mm', corrected: false });
    expect(decideDrawingUnit({ insunits: 6, textHeights: [], extent: 0 })).toMatchObject({ unit: 'm', corrected: false });
  });

  it('shows centimetre precision with a decimal comma', () => {
    expect(defaultPrecision('m')).toBe(2);
    expect(formatDecimal(2.35, defaultPrecision('m'))).toBe('2,35');
    expect(formatDecimal(2350, defaultPrecision('mm'))).toBe('2350');
    expect(formatDecimal(-0.001, 2)).toBe('0,00');
    expect(formatDecimal(1.005, 2)).toBe('1,01');
  });
});
