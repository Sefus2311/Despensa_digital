// Compara una interpretación con un JSON de referencia en seis dimensiones separadas.
// Las referencias siguen la convención 1.0: el peso real va en inventory_quantity y
// los descuentos se integran en el importe de las líneas. Aquí se traducen ambas
// formas a una medida común; nunca se corrigen ni la referencia ni el resultado.
import { toCents } from "@/lib/receipt-import/money";
import { canonicalizeUnit, isKilogramsLabelledAsGrams } from "@/lib/units";

type Rec = Record<string, unknown>;

export interface FieldDifference {
  line: string;
  field: string;
  expected: unknown;
  actual: unknown;
}

export interface NormalizedComparison {
  header: {
    supermarket_ok: boolean;
    date_ok: boolean;
    total_ok: boolean;
    receipt_number_ok: boolean;
    time_ok: boolean;
  };
  /** La IA indica que el ticket no muestra la fecha: no es lo mismo que leerla mal. */
  date_missing_in_document: boolean;
  lines: {
    expected: number;
    found: number;
    matched: number;
    missing: string[];
    extra: string[];
    /** Sobrantes a 0,00 €, como "PUNTS FÍSICS": las referencias las omiten a propósito. */
    ignored_zero_extra: string[];
    /** Coinciden importe (o diferencia explicada por el contrato) y cantidad. */
    correct: number;
  };
  economic: {
    /** Líneas − descuentos generales − devoluciones + redondeo = total de la referencia. */
    reconciles_to_reference_total: boolean;
    errors: FieldDifference[];
    unit_price_differences: FieldDifference[];
  };
  quantity: {
    compared: number;
    errors: FieldDifference[];
    /** Misma compra expresada de otra forma: "1 ud." frente a 2000 gr. de un envase. */
    convention_differences: FieldDifference[];
  };
  text: { exact: number; reordered: number; different: FieldDifference[] };
  commercial: { differences: FieldDifference[] };
  /** Diferencias que nacen del formato de la referencia, no de un error de lectura. */
  contract: { incompatibilities: string[] };
}

function asRecord(value: unknown): Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : {};
}

function asList(value: unknown): Rec[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function normalized(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(value: unknown): string[] {
  return normalized(value).split(" ").filter(Boolean);
}

function similarity(a: unknown, b: unknown): number {
  const left = new Set(tokens(a));
  const right = new Set(tokens(b));
  if (left.size === 0 || right.size === 0) return 0;
  const shared = [...left].filter((token) => right.has(token)).length;
  return shared / new Set([...left, ...right]).size;
}

function amount(value: unknown): number {
  return typeof value === "number" ? toCents(value) : Number.NaN;
}

const MIN_SIMILARITY = 0.5;

/** Empareja por texto exacto, luego por texto más parecido y al final por importe. */
function pairLines(expected: Rec[], actual: Rec[]) {
  const free = new Set(actual.map((_, index) => index));
  const pairs = new Map<Rec, Rec>();
  const claim = (line: Rec, index: number) => {
    free.delete(index);
    pairs.set(line, actual[index]);
  };

  for (const line of expected) {
    const index = [...free].find((i) => normalized(actual[i].raw_text) === normalized(line.raw_text));
    if (index !== undefined) claim(line, index);
  }
  for (const line of expected) {
    if (pairs.has(line)) continue;
    let best = -1;
    let bestScore = MIN_SIMILARITY;
    for (const index of free) {
      const score = similarity(line.raw_text, actual[index].raw_text);
      if (score >= bestScore) {
        best = index;
        bestScore = score;
      }
    }
    if (best >= 0) claim(line, best);
  }
  for (const line of expected) {
    if (pairs.has(line)) continue;
    const index = [...free].find((i) => amount(actual[i].total_price) === amount(line.total_price));
    if (index !== undefined) claim(line, index);
  }
  return { pairs, extra: [...free].map((index) => actual[index]) };
}

/** Cantidad comparable: gramos, mililitros o unidades. */
export function measureOf(line: Rec): { value: number; unit: string } | null {
  const quantity = line.purchase_quantity;
  if (typeof quantity !== "number") return null;
  const inventory = typeof line.inventory_quantity === "number" ? line.inventory_quantity : null;
  const unit = (canonicalizeUnit(String(line.unit ?? "")) ?? "").toLowerCase();

  if (unit === "kg") return { value: quantity * 1000, unit: "gr." };
  if (unit === "l") return { value: quantity * 1000, unit: "ml." };
  if (unit === "gr." || unit === "ml.") {
    if (inventory !== null && inventory > 0) return { value: inventory, unit };
    if (isKilogramsLabelledAsGrams(quantity, unit, inventory)) return { value: quantity * 1000, unit };
    return { value: quantity, unit };
  }
  return { value: quantity, unit };
}

const INTEGRATED_DISCOUNT = /neto|integrad|descuento|promoci|cup[oó]n/i;

function sum(items: Rec[], field: string): number {
  return items.reduce((total, item) => total + (typeof item[field] === "number" ? toCents(item[field] as number) : 0), 0);
}

function sameNullable(a: unknown, b: unknown): boolean {
  return (a ?? null) === (b ?? null) || normalized(a) === normalized(b);
}

export function compareNormalized(actualInput: unknown, referenceInput: unknown): NormalizedComparison {
  const actual = asRecord(actualInput);
  const reference = asRecord(referenceInput);
  const actualReceipt = asRecord(actual.receipt);
  const referenceReceipt = asRecord(reference.receipt);
  const expectedLines = asList(reference.lines);
  const actualLines = asList(actual.lines);
  const generalDiscounts = asList(actual.general_discounts);
  const returns = asList(actual.returns);

  const { pairs, extra } = pairLines(expectedLines, actualLines);
  const zeroExtra = extra.filter((line) => amount(line.total_price) === 0);
  const realExtra = extra.filter((line) => amount(line.total_price) !== 0);

  const computedTotal =
    sum(actualLines, "total_price") -
    sum(generalDiscounts, "amount") -
    sum(returns, "amount") +
    (typeof actualReceipt.rounding_adjustment === "number" ? toCents(actualReceipt.rounding_adjustment) : 0);

  const result: NormalizedComparison = {
    header: {
      supermarket_ok: normalized(actualReceipt.supermarket) === normalized(referenceReceipt.supermarket),
      date_ok: actualReceipt.purchase_date === referenceReceipt.purchase_date,
      total_ok: amount(actualReceipt.total) === amount(referenceReceipt.total),
      receipt_number_ok: sameNullable(actualReceipt.receipt_number, referenceReceipt.receipt_number),
      time_ok: sameNullable(actualReceipt.purchase_time, referenceReceipt.purchase_time),
    },
    date_missing_in_document: actualReceipt.purchase_date === null,
    lines: {
      expected: expectedLines.length,
      found: actualLines.length,
      matched: pairs.size,
      missing: expectedLines.filter((line) => !pairs.has(line)).map((line) => String(line.raw_text)),
      extra: realExtra.map((line) => String(line.raw_text)),
      ignored_zero_extra: zeroExtra.map((line) => String(line.raw_text)),
      correct: 0,
    },
    economic: {
      reconciles_to_reference_total: computedTotal === amount(referenceReceipt.total),
      errors: [],
      unit_price_differences: [],
    },
    quantity: { compared: 0, errors: [], convention_differences: [] },
    text: { exact: 0, reordered: 0, different: [] },
    commercial: { differences: [] },
    contract: { incompatibilities: [] },
  };

  if (generalDiscounts.length > 0) {
    result.contract.incompatibilities.push(
      `La interpretación usa ${generalDiscounts.length} descuento(s) general(es); la referencia 1.0 los integra en las líneas.`
    );
  }
  if (returns.length > 0) {
    result.contract.incompatibilities.push(`La interpretación usa ${returns.length} devolución(es), que la referencia 1.0 no representa.`);
  }

  for (const [expected, found] of pairs) {
    const label = String(expected.raw_text);
    let correct = true;

    // Economía.
    if (amount(expected.total_price) !== amount(found.total_price)) {
      const difference = { line: label, field: "total_price", expected: expected.total_price ?? null, actual: found.total_price ?? null };
      if (INTEGRATED_DISCOUNT.test(String(expected.notes ?? ""))) {
        result.contract.incompatibilities.push(
          `«${label}»: la referencia integra un descuento en el importe (${expected.total_price}); la interpretación da ${found.total_price}.`
        );
      } else {
        result.economic.errors.push(difference);
        correct = false;
      }
    }
    if ((expected.unit_price ?? null) !== null && (found.unit_price ?? null) !== null && amount(expected.unit_price) !== amount(found.unit_price)) {
      result.economic.unit_price_differences.push({ line: label, field: "unit_price", expected: expected.unit_price, actual: found.unit_price });
    }

    // Cantidades y unidades.
    const expectedMeasure = measureOf(expected);
    const foundMeasure = measureOf(found);
    result.quantity.compared += 1;
    if (!expectedMeasure || !foundMeasure) {
      result.quantity.errors.push({ line: label, field: "measure", expected: expectedMeasure, actual: foundMeasure });
      correct = false;
    } else if (expectedMeasure.unit === foundMeasure.unit) {
      if (Math.round(expectedMeasure.value * 1000) !== Math.round(foundMeasure.value * 1000)) {
        result.quantity.errors.push({ line: label, field: "measure", expected: expectedMeasure, actual: foundMeasure });
        correct = false;
      }
    } else if (found.purchase_quantity === expected.purchase_quantity && (foundMeasure.unit === "ud." || expectedMeasure.unit === "ud.")) {
      result.quantity.convention_differences.push({ line: label, field: "measure", expected: expectedMeasure, actual: foundMeasure });
    } else {
      result.quantity.errors.push({ line: label, field: "measure", expected: expectedMeasure, actual: foundMeasure });
      correct = false;
    }
    if (correct) result.lines.correct += 1;

    // Fidelidad del texto.
    if (normalized(expected.raw_text) === normalized(found.raw_text)) {
      result.text.exact += 1;
    } else if ([...tokens(expected.raw_text)].sort().join(" ") === [...tokens(found.raw_text)].sort().join(" ")) {
      result.text.reordered += 1;
    } else {
      result.text.different.push({ line: label, field: "raw_text", expected: expected.raw_text, actual: found.raw_text });
    }

    // Interpretación comercial: se informa, nunca es un error de lectura.
    for (const field of ["product_name", "brand", "category", "is_inventory_item"]) {
      const fallback = field === "is_inventory_item" ? true : null;
      if (!sameNullable(expected[field] ?? fallback, found[field] ?? fallback)) {
        result.commercial.differences.push({ line: label, field, expected: expected[field] ?? fallback, actual: found[field] ?? fallback });
      }
    }
  }

  return result;
}
