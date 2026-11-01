// Compara una interpretación con su JSON de referencia comprobado a mano. Solo
// mide: nunca corrige ni el resultado ni la referencia.
import { toCents } from "@/lib/receipt-import/money";
import { canonicalizeUnit } from "@/lib/units";

type Rec = Record<string, unknown>;

export interface LineDifference {
  line: string;
  field: string;
  expected: unknown;
  actual: unknown;
}

export interface TicketComparison {
  supermarket_ok: boolean;
  date_ok: boolean;
  total_ok: boolean;
  lines_expected: number;
  lines_found: number;
  lines_missing: string[];
  lines_extra: string[];
  /** Coinciden cantidad, unidad, precio unitario, importe y descuento. */
  lines_correct: number;
  quantity_errors: number;
  unit_errors: number;
  price_errors: number;
  discount_errors: number;
  raw_text_differences: number;
  voided_lines_ok: boolean;
  general_discounts_ok: boolean;
  returns_ok: boolean;
  differences: LineDifference[];
  /** Interpretación, no dato del ticket: se informa, pero no cuenta como error de línea. */
  interpretive_differences: LineDifference[];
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

function sameCents(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a ?? null) === (b ?? null);
  }
  return typeof a === "number" && typeof b === "number" && toCents(a) === toCents(b);
}

function sameQuantity(a: unknown, b: unknown): boolean {
  return typeof a === "number" && typeof b === "number" && Math.round(a * 1000) === Math.round(b * 1000);
}

/** Empareja por texto literal y, si no, por importe, sin reutilizar ninguna línea. */
function pairLines(expected: Rec[], actual: Rec[]) {
  const free = new Set(actual.map((_, index) => index));
  const take = (predicate: (line: Rec) => boolean) => {
    for (const index of free) {
      if (predicate(actual[index])) {
        free.delete(index);
        return actual[index];
      }
    }
    return null;
  };

  const matches = new Map<Rec, Rec>();
  for (const line of expected) {
    const match = take((candidate) => normalized(candidate.raw_text) === normalized(line.raw_text));
    if (match) matches.set(line, match);
  }
  for (const line of expected) {
    if (matches.has(line)) continue;
    const match = take((candidate) => sameCents(candidate.total_price, line.total_price));
    if (match) matches.set(line, match);
  }
  return { matches, extra: [...free].map((index) => actual[index]) };
}

function sameAmounts(expected: Rec[], actual: Rec[], field: string): boolean {
  const amounts = (items: Rec[]) => items.map((item) => toCents(Number(item[field]))).sort((a, b) => a - b);
  return JSON.stringify(amounts(expected)) === JSON.stringify(amounts(actual));
}

export function compareWithReference(actualInput: unknown, referenceInput: unknown): TicketComparison {
  const actual = asRecord(actualInput);
  const reference = asRecord(referenceInput);
  const actualReceipt = asRecord(actual.receipt);
  const referenceReceipt = asRecord(reference.receipt);
  const expectedLines = asList(reference.lines);
  const actualLines = asList(actual.lines);

  const { matches, extra } = pairLines(expectedLines, actualLines);

  const result: TicketComparison = {
    supermarket_ok: normalized(actualReceipt.supermarket) === normalized(referenceReceipt.supermarket),
    date_ok: actualReceipt.purchase_date === referenceReceipt.purchase_date,
    total_ok: sameCents(actualReceipt.total, referenceReceipt.total),
    lines_expected: expectedLines.length,
    lines_found: actualLines.length,
    lines_missing: expectedLines.filter((line) => !matches.has(line)).map((line) => String(line.raw_text)),
    lines_extra: extra.map((line) => String(line.raw_text)),
    lines_correct: 0,
    quantity_errors: 0,
    unit_errors: 0,
    price_errors: 0,
    discount_errors: 0,
    raw_text_differences: 0,
    voided_lines_ok:
      asList(actual.voided_lines).length === asList(reference.voided_lines).length &&
      sameAmounts(asList(reference.voided_lines), asList(actual.voided_lines), "voided_amount"),
    general_discounts_ok: sameAmounts(asList(reference.general_discounts), asList(actual.general_discounts), "amount"),
    returns_ok: sameAmounts(asList(reference.returns), asList(actual.returns), "amount"),
    differences: [],
    interpretive_differences: [],
  };

  for (const [expected, found] of matches) {
    const label = String(expected.raw_text);
    const note = (field: string) =>
      result.differences.push({ line: label, field, expected: expected[field] ?? null, actual: found[field] ?? null });
    let correct = true;

    if (!sameQuantity(expected.purchase_quantity, found.purchase_quantity)) {
      result.quantity_errors += 1;
      correct = false;
      note("purchase_quantity");
    }
    if (canonicalizeUnit(String(expected.unit ?? "")) !== canonicalizeUnit(String(found.unit ?? ""))) {
      result.unit_errors += 1;
      correct = false;
      note("unit");
    }
    for (const field of ["unit_price", "total_price"]) {
      if (!sameCents(expected[field], found[field])) {
        result.price_errors += 1;
        correct = false;
        note(field);
      }
    }
    for (const field of ["gross_price", "line_discount"]) {
      if (!sameCents(expected[field], found[field])) {
        result.discount_errors += 1;
        correct = false;
        note(field);
      }
    }
    if (correct) result.lines_correct += 1;

    if (normalized(expected.raw_text) !== normalized(found.raw_text)) {
      result.raw_text_differences += 1;
      note("raw_text");
    }
    for (const field of ["product_name", "category", "brand", "units_per_pack", "is_inventory_item"]) {
      const expectedValue = field === "is_inventory_item" ? (expected[field] ?? true) : (expected[field] ?? null);
      const foundValue = field === "is_inventory_item" ? (found[field] ?? true) : (found[field] ?? null);
      if (normalized(expectedValue) !== normalized(foundValue)) {
        result.interpretive_differences.push({ line: label, field, expected: expectedValue, actual: foundValue });
      }
    }
  }

  return result;
}
