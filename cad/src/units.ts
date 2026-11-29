/* Real units of a CAD drawing. A DWG/DXF says its unit in the INSUNITS header, but many files
 * say what their template said: surveys and site plans drawn in metres often carry
 * "millimetres" or no unit at all, and then a 2.35 m lot side reads "2 mm". The geometry tells
 * the truth: text is drawn at a height that makes sense on paper, and a site has a plausible
 * size. This module weighs that evidence; it has no rendering dependencies so it is unit-tested. */

export type DrawingUnit = 'm' | 'cm' | 'mm';

/** AutoCAD INSUNITS codes. */
export const INSUNITS: Readonly<Record<DrawingUnit, number>> = { mm: 4, cm: 5, m: 6 };
const METRES: Readonly<Record<DrawingUnit, number>> = { m: 1, cm: 0.01, mm: 0.001 };
export const UNIT_LABEL: Readonly<Record<DrawingUnit, string>> = { m: 'metros', cm: 'centímetros', mm: 'milímetros' };

export function unitOfInsunits(code: number | undefined): DrawingUnit | null {
  return code === 4 ? 'mm' : code === 5 ? 'cm' : code === 6 ? 'm' : null;
}

export interface UnitEvidence {
  /** INSUNITS from the file (0 = unitless). */
  insunits: number;
  /** Heights of TEXT/MTEXT in drawing units. */
  textHeights: number[];
  /** Largest side of the drawing extents, in drawing units (0 when unknown). */
  extent: number;
}

export interface UnitDecision {
  unit: DrawingUnit;
  declared: DrawingUnit | null;
  /** True when the geometry contradicts (or fills in for) the header and the unit was changed. */
  corrected: boolean;
  /** Portuguese explanation shown to the user when corrected. */
  reason: string;
}

/* Plausible real sizes. Text on plans is 1.8–5 mm on paper at 1:20 … 1:2500, i.e. 4 cm … 12.5 m
 * in the model; a drawing spans from a 1 m detail to a 50 km network. */
const TEXT_M = { min: 0.035, max: 15 };
const EXTENT_M = { min: 0.8, max: 60_000 };

function median(values: number[]): number | null {
  const v = values.filter(x => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function plausible(unit: DrawingUnit, text: number | null, extent: number): boolean {
  const k = METRES[unit];
  if (text !== null && (text * k < TEXT_M.min || text * k > TEXT_M.max)) return false;
  if (extent > 0 && (extent * k < EXTENT_M.min || extent * k > EXTENT_M.max)) return false;
  return true;
}

const fmt = (v: number) => (v >= 100 ? Math.round(v).toString() : String(parseFloat(v.toPrecision(3)))).replace('.', ',');

/**
 * The unit to measure and plot in. The header wins whenever the geometry is consistent with it;
 * otherwise the plausible unit that gives the most typical sizes. With no evidence either way, an
 * unknown unit is read as millimetres, as AutoCAD does for metric drawings.
 */
export function decideDrawingUnit(evidence: UnitEvidence): UnitDecision {
  const declared = unitOfInsunits(evidence.insunits);
  const text = median(evidence.textHeights);
  const extent = Number.isFinite(evidence.extent) && evidence.extent > 0 ? evidence.extent : 0;
  const keep: UnitDecision = { unit: declared ?? 'mm', declared, corrected: false, reason: '' };
  if (text === null && !extent) return keep;
  if (declared && plausible(declared, text, extent)) return keep;
  // Among the plausible units, the one giving the most typical sizes (text ~30 cm, drawing ~50 m).
  const typical = (unit: DrawingUnit) => (text === null ? 0 : Math.abs(Math.log10(text * METRES[unit] / 0.3)))
    + (extent ? Math.abs(Math.log10(extent * METRES[unit] / 50)) : 0);
  const candidates = (['m', 'mm', 'cm'] as const).filter(u => plausible(u, text, extent)).sort((a, b) => typical(a) - typical(b));
  const unit = candidates[0];
  if (!unit || unit === declared) return keep;
  const said = declared ? `diz ${UNIT_LABEL[declared]}` : 'não diz a unidade';
  const clues: string[] = [];
  if (text !== null) clues.push(`textos com altura ${fmt(text)}`);
  if (extent) clues.push(`desenho com ${fmt(extent)} unidades de largura`);
  return { unit, declared, corrected: true,
    reason: `O arquivo ${said}, mas ${clues.join(' e ') || 'a geometria'} indica${clues.length > 1 ? 'm' : ''} ${UNIT_LABEL[unit]}.` };
}

/** Decimal places shown for a unit by default: centimetre precision. */
export function defaultPrecision(unit: DrawingUnit): number {
  return unit === 'm' ? 2 : unit === 'cm' ? 1 : 0;
}

/** Measurement text with a decimal comma, e.g. 2,35. */
export function formatDecimal(value: number, decimals: number): string {
  const d = Math.max(0, Math.min(8, Math.trunc(decimals)));
  // Decimal-string rounding, so 1,005 rounds to 1,01 like on a calculator.
  const rounded = Number(`${Math.round(Number(`${value}e${d}`))}e-${d}`);
  const text = (Number.isFinite(rounded) ? rounded : value).toFixed(d);
  return (text === `-${(0).toFixed(d)}` ? (0).toFixed(d) : text).replace('.', ',');
}

/* Precision chosen by the user for this session (null = the unit's default). */
let precisionChoice: number | null = null;

export function setPrecisionChoice(decimals: number | null) {
  precisionChoice = decimals === null || !Number.isFinite(decimals) ? null : Math.max(0, Math.min(4, Math.trunc(decimals)));
}

/** Decimals shown for measurements of a drawing in `unit`. */
export function measurePrecision(unit: DrawingUnit): number {
  return precisionChoice ?? defaultPrecision(unit);
}

/** Unit symbol for a drawing unit code, '' when unknown. */
export function unitSymbol(insunits: number | undefined): string {
  return unitOfInsunits(insunits) ?? '';
}
