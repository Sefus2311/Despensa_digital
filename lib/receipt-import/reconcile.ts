// Conciliación económica del contrato receipt_interpretation_v1 (1.1). Lógica pura:
// sin red, sin Supabase y sin efectos. Todavía NO la usa ningún flujo de la app;
// el importador real sigue siendo validate.ts + persist.ts. Reglas y motivos:
// docs/RECEIPT_CONTRACT.md.
//
// `total_price` es siempre el neto pagado. Los descuentos generales y las
// devoluciones viven en bloques propios, con importes en positivo: nunca se
// reparten entre las líneas ni entran en ellas. `discounts[]` y
// `validation.totals_match` no participan en ningún cálculo.
import { formatCents, toCents } from "./money";
import type { ReceiptImportLine, ReceiptImportV1 } from "./types";
import { validateReceiptImport } from "./validate";

export type ReconcileSeverity = "error" | "warning" | "info";
export type ReconcileStatus = "consistent" | "needs_review" | "invalid";

export interface ReconcileFinding {
  code: string;
  severity: ReconcileSeverity;
  path: string;
  message: string;
  expected_cents?: number;
  actual_cents?: number;
}

export type PriceBasis = "ud." | "kg" | "l";
export type GeneralDiscountType = "coupon" | "promotion" | "loyalty" | "other";

export interface LineExtension {
  gross_price: number | null;
  line_discount: number | null;
  discount_text: string | null;
  price_basis: PriceBasis | null;
}

export interface GeneralDiscount {
  raw_text: string;
  type: GeneralDiscountType;
  amount: number;
}

export interface ReceiptReturn {
  raw_text: string;
  product_name: string | null;
  quantity: number;
  unit: string;
  amount: number;
  original_receipt_number: string | null;
}

/**
 * Anulación en caja: corrección dentro de la misma compra. `lines` solo lleva lo
 * realmente comprado; esto es la evidencia de lo impreso y nunca suma.
 */
export interface VoidedLine {
  raw_text: string;
  original_raw_text: string;
  quantity: number;
  charged_amount: number;
  voided_amount: number;
  /** Línea que recoge lo que queda; null si se anuló todo. */
  remaining_line_number: number | null;
}

export interface ReconcileTotals {
  lines_net_cents: number;
  general_discounts_cents: number;
  returns_cents: number;
  rounding_cents: number;
  expected_total_cents: number;
  receipt_total_cents: number;
}

export interface ReconcileResult {
  status: ReconcileStatus;
  findings: ReconcileFinding[];
  totals: ReconcileTotals | null;
  /** Contrato normalizado; solo informativo si el estado es "invalid". */
  data: ReceiptImportV1 | null;
  general_discounts: GeneralDiscount[];
  returns: ReceiptReturn[];
  voided_lines: VoidedLine[];
}

const PRICE_BASES: readonly string[] = ["ud.", "kg", "l"];
const GENERAL_DISCOUNT_TYPES: readonly string[] = ["coupon", "promotion", "loyalty", "other"];
// Una tarjeta regalo o un vale pagan el ticket, no lo abaratan: no son descuentos.
const PAYMENT_TYPES: readonly string[] = ["gift_card", "voucher"];

// Unidad de la línea -> base del precio: divisor para pasar la cantidad a esa base.
const BASIS_DIVISOR: Record<string, Partial<Record<PriceBasis, number>>> = {
  "ud.": { "ud.": 1 },
  kg: { kg: 1 },
  // Con precio por unidad, la cantidad son envases aunque se midan en gr. o ml.
  "gr.": { kg: 1000, "ud.": 1 },
  l: { l: 1 },
  "ml.": { l: 1000, "ud.": 1 },
};

type Rec = Record<string, unknown>;

function isRecord(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function optText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** toCents redondea sin avisar: esto detecta los importes con más de 2 decimales. */
export function hasAtMostTwoDecimals(amount: number): boolean {
  return Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6;
}

/** cantidad × precio en céntimos, con enteros (milésimas de cantidad, diezmilésimas de euro). */
export function lineAmountCents(quantity: number, unitPrice: number, divisor = 1): number {
  const milli = Math.round(quantity * 1000);
  const priceTenThousandths = Math.round(unitPrice * 10000);
  return Math.round((milli * priceTenThousandths) / (100000 * divisor));
}

function normalizedText(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function parseLineExtension(raw: Rec, label: number, add: (f: ReconcileFinding) => void, path: string): LineExtension {
  const money = (field: "gross_price" | "line_discount"): number | null => {
    const value = raw[field];
    if (value === undefined || value === null) return null;
    if (!isFiniteNumber(value) || value < 0) {
      add({
        code: "STRUCTURE",
        severity: "error",
        path: `${path}.${field}`,
        message: `Línea ${label}: «${field}» debe ser un número igual o superior a cero.`,
      });
      return null;
    }
    return value;
  };

  let priceBasis: PriceBasis | null = null;
  if (raw.price_basis !== undefined && raw.price_basis !== null) {
    if (typeof raw.price_basis === "string" && PRICE_BASES.includes(raw.price_basis)) {
      priceBasis = raw.price_basis as PriceBasis;
    } else {
      add({
        code: "STRUCTURE",
        severity: "error",
        path: `${path}.price_basis`,
        message: `Línea ${label}: «price_basis» debe ser ud., kg o l.`,
      });
    }
  }

  return {
    gross_price: money("gross_price"),
    line_discount: money("line_discount"),
    discount_text: optText(raw.discount_text),
    price_basis: priceBasis,
  };
}

function parseGeneralDiscounts(input: Rec, add: (f: ReconcileFinding) => void): GeneralDiscount[] {
  const raw = input.general_discounts;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    add({ code: "STRUCTURE", severity: "error", path: "general_discounts", message: "«general_discounts» debe ser una lista." });
    return [];
  }

  const result: GeneralDiscount[] = [];
  raw.forEach((item, index) => {
    const path = `general_discounts[${index}]`;
    const fail = (message: string) =>
      add({ code: "STRUCTURE", severity: "error", path, message: `Descuento general ${index + 1}: ${message}` });

    if (!isRecord(item)) return fail("formato no válido.");
    const text = optText(item.raw_text);
    if (!text) return fail("falta el texto del ticket (raw_text).");
    if (typeof item.type === "string" && PAYMENT_TYPES.includes(item.type)) {
      return fail(`«${item.type}» es una forma de pago, no un descuento: no reduce el gasto.`);
    }
    if (typeof item.type !== "string" || !GENERAL_DISCOUNT_TYPES.includes(item.type)) {
      return fail("el tipo debe ser coupon, promotion, loyalty u other.");
    }
    if (!isFiniteNumber(item.amount) || item.amount <= 0) {
      return fail("el importe (amount) debe ser un número positivo.");
    }
    result.push({ raw_text: text, type: item.type as GeneralDiscountType, amount: item.amount });
  });
  return result;
}

function parseReturns(input: Rec, add: (f: ReconcileFinding) => void): ReceiptReturn[] {
  const raw = input.returns;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    add({ code: "STRUCTURE", severity: "error", path: "returns", message: "«returns» debe ser una lista." });
    return [];
  }

  const result: ReceiptReturn[] = [];
  raw.forEach((item, index) => {
    const path = `returns[${index}]`;
    const fail = (message: string) =>
      add({ code: "STRUCTURE", severity: "error", path, message: `Devolución ${index + 1}: ${message}` });

    if (!isRecord(item)) return fail("formato no válido.");
    const text = optText(item.raw_text);
    const unit = optText(item.unit);
    if (!text) return fail("falta el texto del ticket (raw_text).");
    if (!unit) return fail("falta la unidad (unit).");
    if (!isFiniteNumber(item.quantity) || item.quantity <= 0) {
      return fail("la cantidad (quantity) debe ser un número positivo.");
    }
    if (!isFiniteNumber(item.amount) || item.amount <= 0) {
      return fail("el importe (amount) debe ser un número positivo.");
    }
    result.push({
      raw_text: text,
      product_name: optText(item.product_name),
      quantity: item.quantity,
      unit,
      amount: item.amount,
      original_receipt_number: optText(item.original_receipt_number),
    });
  });
  return result;
}

function parseVoidedLines(input: Rec, add: (f: ReconcileFinding) => void): VoidedLine[] {
  const raw = input.voided_lines;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    add({ code: "STRUCTURE", severity: "error", path: "voided_lines", message: "«voided_lines» debe ser una lista." });
    return [];
  }

  const result: VoidedLine[] = [];
  raw.forEach((item, index) => {
    const path = `voided_lines[${index}]`;
    const fail = (message: string) =>
      add({ code: "STRUCTURE", severity: "error", path, message: `Anulación ${index + 1}: ${message}` });

    if (!isRecord(item)) return fail("formato no válido.");
    const text = optText(item.raw_text);
    const original = optText(item.original_raw_text);
    if (!text || !original) return fail("faltan los textos del ticket (raw_text y original_raw_text).");
    if (!isFiniteNumber(item.quantity) || item.quantity <= 0) {
      return fail("la cantidad (quantity) debe ser un número positivo.");
    }
    if (!isFiniteNumber(item.charged_amount) || item.charged_amount <= 0) {
      return fail("el importe cobrado (charged_amount) debe ser un número positivo.");
    }
    if (!isFiniteNumber(item.voided_amount) || item.voided_amount <= 0) {
      return fail("el importe anulado (voided_amount) debe ser un número positivo.");
    }
    const remaining = item.remaining_line_number;
    if (remaining !== undefined && remaining !== null && !Number.isInteger(remaining)) {
      return fail("«remaining_line_number» debe ser un número de línea.");
    }
    result.push({
      raw_text: text,
      original_raw_text: original,
      quantity: item.quantity,
      charged_amount: item.charged_amount,
      voided_amount: item.voided_amount,
      remaining_line_number: (remaining as number | null | undefined) ?? null,
    });
  });
  return result;
}

/** E8: lo que queda tras anular (cobrado − anulado) debe ser 0 o una línea real. */
function checkVoidedLines(voided: VoidedLine[], lines: ReceiptImportLine[], add: (f: ReconcileFinding) => void) {
  voided.forEach((item, index) => {
    const path = `voided_lines[${index}]`;
    checkDecimals(item.charged_amount, `${path}.charged_amount`, add);
    checkDecimals(item.voided_amount, `${path}.voided_amount`, add);

    const remaining = toCents(item.charged_amount) - toCents(item.voided_amount);
    if (remaining < 0) {
      add({
        code: "E8_VOID_EXCEEDS_CHARGE",
        severity: "error",
        path,
        message: `Anulación ${index + 1}: se anula más (${formatCents(toCents(item.voided_amount))}) de lo cobrado (${formatCents(toCents(item.charged_amount))}).`,
      });
      return;
    }
    if (remaining === 0) return;

    const line = lines.find((l) => l.line_number === item.remaining_line_number);
    if (!line || toCents(line.total_price) !== remaining) {
      add({
        code: "E8_VOID_REMAINDER",
        severity: "error",
        path,
        message: `Anulación ${index + 1}: quedan ${formatCents(remaining)} y ninguna línea indicada recoge ese importe.`,
        expected_cents: remaining,
        actual_cents: line ? toCents(line.total_price) : undefined,
      });
    }
  });
}

function checkDecimals(amount: number | null, path: string, add: (f: ReconcileFinding) => void) {
  if (amount !== null && !hasAtMostTwoDecimals(amount)) {
    add({ code: "E1_DECIMALS", severity: "error", path, message: `El importe ${amount} tiene más de 2 decimales.` });
  }
}

function checkLine(line: ReceiptImportLine, ext: LineExtension, path: string, add: (f: ReconcileFinding) => void) {
  const label = line.line_number;
  checkDecimals(line.total_price, `${path}.total_price`, add);
  checkDecimals(ext.gross_price, `${path}.gross_price`, add);
  checkDecimals(ext.line_discount, `${path}.line_discount`, add);

  const netCents = toCents(line.total_price);
  const discountCents = ext.line_discount === null ? null : toCents(ext.line_discount);
  const grossCents = ext.gross_price === null ? null : toCents(ext.gross_price);

  // E3: un bruto sin descuento declarado debe coincidir con el neto.
  if (grossCents !== null) {
    const expectedNet = grossCents - (discountCents ?? 0);
    if (discountCents !== null && discountCents > grossCents) {
      add({
        code: "E3_DISCOUNT_EXCEEDS_GROSS",
        severity: "error",
        path: `${path}.line_discount`,
        message: `Línea ${label}: el descuento (${formatCents(discountCents)}) supera el importe bruto (${formatCents(grossCents)}).`,
        expected_cents: grossCents,
        actual_cents: discountCents,
      });
    } else if (expectedNet !== netCents) {
      add({
        code: "E3_LINE_DISCOUNT",
        severity: "error",
        path: `${path}.total_price`,
        message: `Línea ${label}: bruto menos descuento da ${formatCents(expectedNet)}, pero el neto es ${formatCents(netCents)}.`,
        expected_cents: expectedNet,
        actual_cents: netCents,
      });
    }
  }

  // E2: cantidad × precio frente al bruto (declarado o neto + descuento).
  if (line.unit_price === null) return;
  const unit = line.unit.toLowerCase();
  const basis: PriceBasis | null = ext.price_basis ?? (unit === "ud." || unit === "kg" || unit === "l" ? unit : null);
  const divisor = basis ? BASIS_DIVISOR[unit]?.[basis] : undefined;
  if (divisor === undefined) {
    add({
      code: "E2_NOT_COMPARABLE",
      severity: "info",
      path: `${path}.unit_price`,
      message: `Línea ${label}: no se compara cantidad × precio (${line.unit}${basis ? ` con precio por ${basis}` : " sin price_basis"}).`,
    });
    return;
  }

  const expected = lineAmountCents(line.purchase_quantity, line.unit_price, divisor);
  const actual = grossCents ?? netCents + (discountCents ?? 0);
  const difference = Math.abs(expected - actual);
  if (difference === 1) {
    add({
      code: "E2_ROUNDING",
      severity: "info",
      path: `${path}.total_price`,
      message: `Línea ${label}: diferencia de redondeo de 1 céntimo en cantidad × precio.`,
      expected_cents: expected,
      actual_cents: actual,
    });
  } else if (difference > 1) {
    add({
      code: "E2_LINE_AMOUNT",
      severity: "error",
      path: `${path}.total_price`,
      message: `Línea ${label}: cantidad × precio da ${formatCents(expected)}, pero el importe es ${formatCents(actual)}.`,
      expected_cents: expected,
      actual_cents: actual,
    });
  }
}

/** E4: nunca es error. Muchos tickets no desglosan todo: el total lo decide E5. */
function checkTaxes(data: ReceiptImportV1, add: (f: ReconcileFinding) => void) {
  const compare = (code: string, path: string, label: string, expected: number, actual: number) => {
    const difference = Math.abs(expected - actual);
    if (difference === 0) return;
    add({
      code,
      severity: difference === 1 ? "info" : "warning",
      path,
      message: `${label}: se esperaba ${formatCents(expected)} y figura ${formatCents(actual)}.`,
      expected_cents: expected,
      actual_cents: actual,
    });
  };

  const { subtotal, tax_total: taxTotal, total, taxes } = data.receipt;
  if (subtotal !== null && taxTotal !== null) {
    compare("E4_SUBTOTAL", "receipt.subtotal", "Subtotal más impuestos", toCents(subtotal) + toCents(taxTotal), toCents(total));
  }
  taxes.forEach((tax, index) => {
    const path = `receipt.taxes[${index}]`;
    if (tax.taxable_base === null || tax.tax_amount === null) return;
    if (tax.total_with_tax !== null) {
      compare("E4_TAX_TOTAL", path, "Base más cuota", toCents(tax.taxable_base) + toCents(tax.tax_amount), toCents(tax.total_with_tax));
    }
    if (tax.rate !== null) {
      compare("E4_TAX_RATE", path, "Cuota según el tipo", Math.round(toCents(tax.taxable_base) * (tax.rate / 100)), toCents(tax.tax_amount));
    }
  });
}

function statusOf(findings: ReconcileFinding[]): ReconcileStatus {
  if (findings.some((f) => f.severity === "error")) return "invalid";
  return findings.some((f) => f.severity === "warning") ? "needs_review" : "consistent";
}

/** Valida la estructura y concilia los importes. `today` (AAAA-MM-DD) se inyecta en los tests. */
export function reconcileReceipt(
  input: unknown,
  { today = new Date().toISOString().slice(0, 10) }: { today?: string } = {}
): ReconcileResult {
  const findings: ReconcileFinding[] = [];
  const add = (finding: ReconcileFinding) => findings.push(finding);

  const validated = validateReceiptImport(input, { mode: "lab" });
  if (!validated.ok) {
    validated.issues.forEach((issue) =>
      add({ code: "STRUCTURE", severity: "error", path: issue.path, message: issue.message })
    );
    return {
      status: "invalid",
      findings,
      totals: null,
      data: null,
      general_discounts: [],
      returns: [],
      voided_lines: [],
    };
  }

  const { data } = validated;
  const raw = input as Rec;
  const rawLines = raw.lines as Rec[];

  const generalDiscounts = parseGeneralDiscounts(raw, add);
  const returns = parseReturns(raw, add);
  const voidedLines = parseVoidedLines(raw, add);
  checkVoidedLines(voidedLines, data.lines, add);

  const extensions = data.lines.map((line, index) =>
    parseLineExtension(rawLines[index], line.line_number, add, `lines[${index}]`)
  );
  data.lines.forEach((line, index) => checkLine(line, extensions[index], `lines[${index}]`, add));

  generalDiscounts.forEach((d, i) => checkDecimals(d.amount, `general_discounts[${i}].amount`, add));
  returns.forEach((r, i) => checkDecimals(r.amount, `returns[${i}].amount`, add));
  checkDecimals(data.receipt.total, "receipt.total", add);

  const receiptRaw = raw.receipt as Rec;
  let roundingCents = 0;
  if (receiptRaw.rounding_adjustment !== undefined && receiptRaw.rounding_adjustment !== null) {
    if (!isFiniteNumber(receiptRaw.rounding_adjustment)) {
      add({
        code: "STRUCTURE",
        severity: "error",
        path: "receipt.rounding_adjustment",
        message: "«rounding_adjustment» debe ser un número.",
      });
    } else {
      checkDecimals(receiptRaw.rounding_adjustment, "receipt.rounding_adjustment", add);
      roundingCents = toCents(receiptRaw.rounding_adjustment);
      // Siempre visible: un ajuste no puede pasar inadvertido.
      if (roundingCents !== 0) {
        add({
          code: "E5_ROUNDING_ADJUSTMENT",
          severity: "warning",
          path: "receipt.rounding_adjustment",
          message: `El ticket declara un ajuste de redondeo de ${formatCents(roundingCents)}: compruébalo con el PDF.`,
        });
      }
    }
  }

  // E5: sin tolerancia.
  const linesNet = data.lines.reduce((sum, line) => sum + toCents(line.total_price), 0);
  const discounts = generalDiscounts.reduce((sum, d) => sum + toCents(d.amount), 0);
  const returned = returns.reduce((sum, r) => sum + toCents(r.amount), 0);
  const expectedTotal = linesNet - discounts - returned + roundingCents;
  const receiptTotal = toCents(data.receipt.total);
  if (expectedTotal !== receiptTotal) {
    add({
      code: "E5_TOTAL",
      severity: "error",
      path: "receipt.total",
      message: `Las líneas, descuentos y devoluciones dan ${formatCents(expectedTotal)}, pero el total del ticket es ${formatCents(receiptTotal)}.`,
      expected_cents: expectedTotal,
      actual_cents: receiptTotal,
    });
  }

  checkTaxes(data, add);

  // E6: el mismo texto como descuento de línea y como descuento general.
  const generalTexts = new Set(generalDiscounts.map((d) => normalizedText(d.raw_text)));
  extensions.forEach((ext, index) => {
    if (ext.discount_text && generalTexts.has(normalizedText(ext.discount_text))) {
      add({
        code: "E6_POSSIBLE_DOUBLE_DISCOUNT",
        severity: "warning",
        path: `lines[${index}].discount_text`,
        message: `Línea ${data.lines[index].line_number}: «${ext.discount_text}» figura también como descuento general; puede estar contado dos veces.`,
      });
    }
  });

  // E7: la lista antigua se conserva, pero nunca suma.
  if (data.discounts.length > 0) {
    add({
      code: "E7_LEGACY_DISCOUNTS_IGNORED",
      severity: "info",
      path: "discounts",
      message: "«discounts» es informativo y no interviene en el cálculo.",
    });
  }

  if (data.receipt.purchase_date === "") {
    add({
      code: "DATE_MISSING",
      severity: "warning",
      path: "receipt.purchase_date",
      message: "El ticket no muestra una fecha legible: hay que pedírsela al usuario.",
    });
  } else if (data.receipt.purchase_date > today) {
    add({
      code: "DATE_IN_FUTURE",
      severity: "warning",
      path: "receipt.purchase_date",
      message: `La fecha de compra (${data.receipt.purchase_date}) es posterior a hoy.`,
    });
  }

  return {
    status: statusOf(findings),
    findings,
    totals: {
      lines_net_cents: linesNet,
      general_discounts_cents: discounts,
      returns_cents: returned,
      rounding_cents: roundingCents,
      expected_total_cents: expectedTotal,
      receipt_total_cents: receiptTotal,
    },
    data,
    general_discounts: generalDiscounts,
    returns,
    voided_lines: voidedLines,
  };
}
