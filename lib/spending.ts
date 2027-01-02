// Lógica pura (sin Supabase) para el resumen de gasto de Historial y de
// Control del gasto -- separada de las páginas para poder testearla sin red
// ni base de datos.
import { normalizeSupermarketName } from "@/lib/supermarkets";

export interface DateRange {
  /** YYYY-MM-DD, inclusive */
  start: string;
  /** YYYY-MM-DD, exclusivo */
  end: string;
}

function toISODate(year: number, monthIndex: number, day: number): string {
  // Date normaliza componentes fuera de rango (monthIndex 12 -> enero del año
  // siguiente), así que "mes siguiente"/"año siguiente" se puede pedir
  // directamente sin lógica de desbordamiento a mano.
  const d = new Date(year, monthIndex, day);
  const yyyy = d.getFullYear().toString().padStart(4, "0");
  const mm = (d.getMonth() + 1).toString().padStart(2, "0");
  const dd = d.getDate().toString().padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Límites del mes natural que contiene `referenceDate`, en la zona horaria
 * local del proceso que ejecuta esto (el servidor de Next.js) -- coherente
 * con que `receipts.purchase_date` es una fecha de calendario sin hora.
 */
export function getMonthBoundaries(referenceDate: Date): DateRange {
  const year = referenceDate.getFullYear();
  const month = referenceDate.getMonth();
  return { start: toISODate(year, month, 1), end: toISODate(year, month + 1, 1) };
}

/** Límites del año natural que contiene `referenceDate`. */
export function getYearBoundaries(referenceDate: Date): DateRange {
  const year = referenceDate.getFullYear();
  return { start: toISODate(year, 0, 1), end: toISODate(year + 1, 0, 1) };
}

/** Primer día del mes de `date`, `delta` meses antes/después. */
export function shiftMonth(date: Date, delta: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + delta, 1);
}

/** Primer día del año de `date`, `delta` años antes/después. */
export function shiftYear(date: Date, delta: number): Date {
  return new Date(date.getFullYear() + delta, 0, 1);
}

const MONTH_PARAM_RE = /^(\d{4})-(\d{2})$/;

/** "2026-09" -> 1 de septiembre de 2026. Valor ausente/inválido -> `fallback`. */
export function parseMonthParam(value: string | undefined, fallback: Date): Date {
  const match = value ? MONTH_PARAM_RE.exec(value) : null;
  if (!match) return new Date(fallback.getFullYear(), fallback.getMonth(), 1);
  const [, year, month] = match;
  return new Date(Number(year), Number(month) - 1, 1);
}

export function formatMonthParam(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

const YEAR_PARAM_RE = /^\d{4}$/;

/** "2025" -> 1 de enero de 2025. Valor ausente/inválido -> `fallback`. */
export function parseYearParam(value: string | undefined, fallback: Date): Date {
  if (!value || !YEAR_PARAM_RE.test(value)) return new Date(fallback.getFullYear(), 0, 1);
  return new Date(Number(value), 0, 1);
}

export function formatYearParam(date: Date): string {
  return String(date.getFullYear());
}

function monthOf(dateOnly: string): Date {
  return new Date(Number(dateOnly.slice(0, 4)), Number(dateOnly.slice(5, 7)) - 1, 1);
}

/**
 * ¿Se puede retroceder un mes más desde `selectedMonth`? No, si no hay ningún
 * dato (`earliestPurchaseDate` nulo) o si el mes anterior ya queda antes del
 * mes de la compra más antigua -- así el botón "‹" nunca lleva a un mes que
 * no puede tener compras.
 */
export function canGoToPreviousMonth(selectedMonth: Date, earliestPurchaseDate: string | null): boolean {
  if (!earliestPurchaseDate) return false;
  return shiftMonth(selectedMonth, -1) >= monthOf(earliestPurchaseDate);
}

/** ¿Se puede avanzar un mes más? No, más allá del mes actual (no hay compras futuras). */
export function canGoToNextMonth(selectedMonth: Date, today: Date = new Date()): boolean {
  return shiftMonth(selectedMonth, 1) <= new Date(today.getFullYear(), today.getMonth(), 1);
}

/** Igual que canGoToPreviousMonth, para años. */
export function canGoToPreviousYear(selectedYear: Date, earliestPurchaseDate: string | null): boolean {
  if (!earliestPurchaseDate) return false;
  return shiftYear(selectedYear, -1).getFullYear() >= Number(earliestPurchaseDate.slice(0, 4));
}

/** Igual que canGoToNextMonth, para años. */
export function canGoToNextYear(selectedYear: Date, today: Date = new Date()): boolean {
  return shiftYear(selectedYear, 1).getFullYear() <= today.getFullYear();
}

const MONTH_LABEL_FORMATTER = new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric" });

/** "septiembre de 2026" -> "Septiembre de 2026". */
export function formatMonthLabel(date: Date): string {
  const raw = MONTH_LABEL_FORMATTER.format(date);
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function isSameMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

export function isSameYear(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear();
}

/** Valor del <select> para "todos los comercios" (sin filtro). */
export const STORE_FILTER_ALL = "";
/** Valor del <select> para las compras sin comercio identificado. */
export const STORE_FILTER_UNIDENTIFIED = "__sin_identificar__";
export const UNIDENTIFIED_STORE_LABEL = "Sin identificar";

/**
 * Traduce el valor del <select> "Lugar de compra" al parámetro p_store_key
 * que espera get_home_spending_summary()/el filtro de la lista: null = sin
 * filtro, "" = sólo compras sin comercio (store_key normaliza a "" cuando
 * store_name es nulo), cualquier otro valor = ese store_key tal cual (ya
 * viene normalizado desde SQL, no hace falta volver a normalizarlo aquí).
 */
export function resolveStoreFilterParam(searchParamValue: string | undefined): string | null {
  if (!searchParamValue || searchParamValue === STORE_FILTER_ALL) return null;
  if (searchParamValue === STORE_FILTER_UNIDENTIFIED) return "";
  return searchParamValue;
}

export interface StoreFilterOption {
  value: string;
  label: string;
}

/**
 * Construye las opciones del filtro a partir de las filas
 * {store_key, store_name} de los tickets de la Casa. store_key ya viene
 * normalizado por SQL (normalize_product_text), así que aquí sólo se
 * deduplica y se ordena -- no se reimplementa ninguna normalización.
 */
export function buildStoreFilterOptions(
  rows: { store_key: string | null; store_name: string | null }[]
): StoreFilterOption[] {
  const labelByKey = new Map<string, string>();

  for (const row of rows) {
    const key = row.store_key ?? "";
    if (labelByKey.has(key)) continue;
    const label = key === "" ? UNIDENTIFIED_STORE_LABEL : row.store_name?.trim() || UNIDENTIFIED_STORE_LABEL;
    labelByKey.set(key, label);
  }

  const named = [...labelByKey.entries()]
    .filter(([key]) => key !== "")
    .sort((a, b) => a[1].localeCompare(b[1], "es"));

  const options: StoreFilterOption[] = [{ value: STORE_FILTER_ALL, label: "Todos" }];
  for (const [key, label] of named) {
    options.push({ value: key, label });
  }
  if (labelByKey.has("")) {
    options.push({ value: STORE_FILTER_UNIDENTIFIED, label: UNIDENTIFIED_STORE_LABEL });
  }

  return options;
}

// ----------------------------------------------------------------------------
// Control del gasto: desglose de un mes por centro de compra.
// ----------------------------------------------------------------------------

/** Redondeo a céntimos: sumar en euros con coma flotante puede descuadrar el total frente al desglose. */
function toCents(amount: number): number {
  return Math.round(amount * 100);
}

export interface StoreSpending {
  storeKey: string;
  /** Nombre del comercio ya normalizado a MAYÚSCULAS (o "Sin identificar" en mayúsculas si no hay nombre). */
  storeLabel: string;
  /** Euros, 2 decimales. */
  total: number;
}

export interface MonthlySpendingSummary {
  /** Euros; es exactamente la suma de `byStore` (mismo cálculo, no dos totales independientes). */
  total: number;
  /** De mayor a menor gasto. */
  byStore: StoreSpending[];
}

/**
 * Agrupa por `store_key` (misma clave normalizada que usa el filtro de
 * Historial) y suma en céntimos para que el total mostrado en la cabecera
 * coincida exactamente con la suma del desglose, sin depender de que un
 * segundo cálculo (p. ej. en SQL) redondee igual. No filtra por estado ni
 * por Casa: eso ya lo hace la consulta que produce `rows` (mismo criterio
 * que get_home_spending_summary -- home_id propio, status = 'reviewed').
 */
export function summarizeSpendingByStore(
  rows: { store_key: string | null; store_name: string | null; total_amount: number | null }[]
): MonthlySpendingSummary {
  const centsByKey = new Map<string, number>();
  const labelByKey = new Map<string, string>();

  for (const row of rows) {
    const key = row.store_key ?? "";
    if (!labelByKey.has(key)) {
      labelByKey.set(key, normalizeSupermarketName(row.store_name || UNIDENTIFIED_STORE_LABEL));
    }
    centsByKey.set(key, (centsByKey.get(key) ?? 0) + toCents(row.total_amount ?? 0));
  }

  const byStore = [...centsByKey.entries()]
    .map(([storeKey, cents]) => ({ storeKey, storeLabel: labelByKey.get(storeKey)!, total: cents / 100 }))
    .sort((a, b) => b.total - a.total);

  const totalCents = [...centsByKey.values()].reduce((sum, cents) => sum + cents, 0);
  return { total: totalCents / 100, byStore };
}

// ----------------------------------------------------------------------------
// Control del gasto: gráfica del gasto por mes.
// ----------------------------------------------------------------------------

/**
 * Primer día que tiene en cuenta Control del gasto (YYYY-MM-DD, primero de mes).
 * Septiembre de 2026 fue el primer mes de uso de la app y quedó incompleto: no
 * sale en la gráfica, la tabla, la media ni la navegación de /gasto. Los tickets
 * anteriores se conservan y siguen en Historial.
 */
export const SPENDING_START_DATE = "2026-10-01";

/** El mes pedido, o el primero de Control del gasto si es anterior (p. ej. ?mes=2026-09 escrito a mano). */
export function clampToSpendingStart(month: Date): Date {
  const first = monthOf(SPENDING_START_DATE);
  return month < first ? first : month;
}

/** Meses que muestra la gráfica como máximo. */
export const SPENDING_CHART_MONTHS = 12;

/** Último mes de la ventana: el actual, o el necesario para que el seleccionado quepa en ella. */
function lastChartMonth(selectedMonth: Date, today: Date): Date {
  const span = SPENDING_CHART_MONTHS - 1;
  const current = new Date(today.getFullYear(), today.getMonth(), 1);
  return selectedMonth < shiftMonth(current, -span) ? shiftMonth(selectedMonth, span) : current;
}

/**
 * Rango de fechas de la ventana completa de la gráfica (para la consulta).
 * No depende de la compra más antigua, así que se puede consultar en paralelo
 * con ella; los meses anteriores los descarta getSpendingChartMonths.
 */
export function getSpendingChartRange(selectedMonth: Date, today: Date = new Date()): DateRange {
  const last = lastChartMonth(selectedMonth, today);
  return {
    start: getMonthBoundaries(shiftMonth(last, -(SPENDING_CHART_MONTHS - 1))).start,
    end: getMonthBoundaries(last).end,
  };
}

/**
 * Meses de la gráfica, del más antiguo al más reciente: los últimos
 * SPENDING_CHART_MONTHS acabando en el mes actual, sin empezar antes del mes
 * de la compra más antigua (no se dibujan meses que no pueden tener compras).
 * Si el mes seleccionado queda antes de esa ventana, la ventana se desplaza
 * para que lo incluya. Sin compras (`earliestPurchaseDate` nulo) -> [].
 */
export function getSpendingChartMonths(
  selectedMonth: Date,
  earliestPurchaseDate: string | null,
  today: Date = new Date()
): Date[] {
  if (!earliestPurchaseDate) return [];
  const last = lastChartMonth(selectedMonth, today);
  const earliest = monthOf(earliestPurchaseDate);
  const months: Date[] = [];
  for (let i = SPENDING_CHART_MONTHS - 1; i >= 0; i--) {
    const month = shiftMonth(last, -i);
    if (month >= earliest) months.push(month);
  }
  return months;
}

export interface MonthSpendingPoint {
  /** "2026-11" (mismo formato que el parámetro ?mes=). */
  month: string;
  /** Euros, 2 decimales. */
  total: number;
  tickets: number;
  /** Mes actual: todavía incompleto. */
  isCurrent: boolean;
}

/**
 * Gasto de cada mes de `months`, sumado en céntimos (mismo criterio que
 * summarizeSpendingByStore, así que la barra del mes coincide con su «Gasto del
 * mes»). Los meses sin compras salen con 0. Como en el desglose, el filtro por
 * Casa/estado lo hace la consulta que produce `rows`.
 */
export function summarizeSpendingByMonth(
  rows: { purchase_date: string | null; total_amount: number | null }[],
  months: Date[],
  today: Date = new Date()
): MonthSpendingPoint[] {
  const centsByMonth = new Map<string, number>();
  const ticketsByMonth = new Map<string, number>();
  for (const row of rows) {
    if (!row.purchase_date) continue;
    const key = row.purchase_date.slice(0, 7);
    centsByMonth.set(key, (centsByMonth.get(key) ?? 0) + toCents(row.total_amount ?? 0));
    ticketsByMonth.set(key, (ticketsByMonth.get(key) ?? 0) + 1);
  }

  return months.map((month) => {
    const key = formatMonthParam(month);
    return {
      month: key,
      total: (centsByMonth.get(key) ?? 0) / 100,
      tickets: ticketsByMonth.get(key) ?? 0,
      isCurrent: isSameMonth(month, today),
    };
  });
}

/** Media de los meses ya cerrados (el mes en curso, incompleto, no cuenta). Sin meses cerrados -> null. */
export function averageClosedMonths(points: MonthSpendingPoint[]): number | null {
  const closed = points.filter((p) => !p.isCurrent);
  if (closed.length === 0) return null;
  const cents = closed.reduce((sum, p) => sum + toCents(p.total), 0);
  return Math.round(cents / closed.length) / 100;
}

// ----------------------------------------------------------------------------
// Control del gasto: referencia del INE para Cataluña.
// ----------------------------------------------------------------------------

/**
 * Gasto medio en alimentos y bebidas no alcohólicas en Cataluña, en euros por
 * persona y AÑO (grupo 01 de la Encuesta de Presupuestos Familiares del INE).
 * No incluye alcohol, limpieza, higiene ni restaurantes. El INE lo publica una
 * vez al año, a finales de junio: para actualizarlo basta con cambiar este objeto.
 * Consulta: https://www.idescat.cat/indicadors/?id=basics&n=10425&lang=es
 */
export const INE_FOOD_REFERENCE = {
  region: "Cataluña",
  year: 2025,
  publishedOn: "25/06/2026",
  annualPerPerson: 2339,
} as const;

/** Opciones del selector «Personas en casa»: de 1 a este número. */
export const MAX_HOUSEHOLD_SIZE = 8;

/** Valor guardado en la cookie -> personas en casa. Ausente o inválido -> 1. */
export function parseHouseholdSize(value: string | undefined): number {
  const size = Number(value);
  return Number.isInteger(size) && size >= 1 && size <= MAX_HOUSEHOLD_SIZE ? size : 1;
}

/** Cookie (por navegador y Casa) con las personas en casa elegidas en la gráfica de /gasto. */
export function householdSizeCookieName(homeId: string): string {
  return `household_size_${homeId}`;
}

/** Referencia mensual del INE para `householdSize` personas: importe por persona (a céntimos) × personas. */
export function ineMonthlyReference(householdSize: number): number {
  return (toCents(INE_FOOD_REFERENCE.annualPerPerson / 12) * householdSize) / 100;
}
