"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Select } from "@/components/ui/Select";
import { formatCurrency } from "@/lib/format";
import {
  householdSizeCookieName,
  INE_FOOD_REFERENCE,
  ineMonthlyReference,
  MAX_HOUSEHOLD_SIZE,
  type MonthSpendingPoint,
} from "@/lib/spending";

const HEIGHT = 190;
const PAD = { top: 24, right: 4, bottom: 34, left: 40 };
const MONTH_NAME = new Intl.DateTimeFormat("es-ES", { month: "long" });
const WHOLE_EUROS = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 0 });

function monthDate(month: string): Date {
  return new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);
}

function monthName(month: string): string {
  return MONTH_NAME.format(monthDate(month));
}

function monthLabel(month: string): string {
  const name = monthName(month);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} de ${month.slice(0, 4)}`;
}

/** Paso «redondo» (1, 2, 2,5, 5 × 10^n) para unas `target` líneas de rejilla. */
function niceStep(max: number, target: number): number {
  const raw = max / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const f of [1, 2, 2.5, 5, 10]) if (f * pow >= raw) return f * pow;
  return 10 * pow;
}

/** Barra con el extremo superior redondeado y la base recta sobre la línea de cero. */
function barPath(x: number, baseline: number, width: number, height: number): string {
  const r = Math.min(4, width / 2, height);
  const top = baseline - height;
  return `M${x},${baseline} V${top + r} Q${x},${top} ${x + r},${top} H${x + width - r} Q${x + width},${top} ${x + width},${top + r} V${baseline} Z`;
}

function peopleLabel(size: number): string {
  return `${size} ${size === 1 ? "persona" : "personas"}`;
}

/** Se guarda en una cookie (un año) para que el servidor ya pinte la línea correcta al volver. */
function saveHouseholdSize(homeId: string, size: number) {
  document.cookie = `${householdSizeCookieName(homeId)}=${size}; path=/; max-age=31536000; samesite=lax`;
}

// Gráfica del gasto por mes de «Control del gasto». Barras en SVG propio (sin
// librería) que se redibujan al ancho disponible: en pantallas estrechas los
// meses se abrevian a una letra. Tocar una barra navega a ese mes (?mes=),
// igual que las flechas del MonthNavigator. El mes en curso va rayado y no
// cuenta para la media (la calcula la página con averageClosedMonths). La línea
// azul de trazos es la referencia del INE para las personas en casa elegidas.
export function SpendingChart({
  points,
  selectedMonth,
  average,
  homeId,
  initialHouseholdSize,
}: {
  points: MonthSpendingPoint[];
  selectedMonth: string;
  average: number | null;
  homeId: string;
  initialHouseholdSize: number;
}) {
  const router = useRouter();
  const containerRef = useRef<HTMLDivElement>(null);
  const focusAfterNavigation = useRef(false);
  const [width, setWidth] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const [householdSize, setHouseholdSize] = useState(initialHouseholdSize);
  const reference = ineMonthlyReference(householdSize);
  const patternId = useId();

  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    setWidth(node.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const selectedIndex = points.findIndex((p) => p.month === selectedMonth);

  // Tras moverse con el teclado, el foco sigue a la barra del nuevo mes.
  useEffect(() => {
    if (!focusAfterNavigation.current) return;
    focusAfterNavigation.current = false;
    containerRef.current?.querySelector<SVGGElement>('[data-selected="true"]')?.focus();
  }, [selectedMonth]);

  function goTo(index: number, fromKeyboard = false) {
    const point = points[index];
    if (!point || point.month === selectedMonth) return;
    focusAfterNavigation.current = fromKeyboard;
    setHovered(null);
    router.push(`/gasto?mes=${point.month}`, { scroll: false });
  }

  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const slot = points.length > 0 ? innerW / points.length : 0;
  const barW = Math.max(6, Math.min(28, slot * 0.62));
  const shortLabels = slot >= 26;

  const max = Math.max(...points.map((p) => p.total), average ?? 0, reference);
  const step = max > 0 ? niceStep(max, 3) : 1;
  const top = Math.max(step, Math.ceil(max / step) * step);
  const y = (v: number) => PAD.top + innerH - (v / top) * innerH;
  const baseline = y(0);
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);

  const selected = selectedIndex >= 0 ? points[selectedIndex] : null;
  const selectedCx = PAD.left + slot * selectedIndex + slot / 2;
  const valueText = selected ? formatCurrency(selected.total) : "";
  const valueWidth = valueText.length * 6.6;
  const valueX = Math.min(Math.max(selectedCx, PAD.left + valueWidth / 2), width - PAD.right - valueWidth / 2);
  const valueY = selected ? y(selected.total) - 7 : 0;

  const hoveredPoint = hovered !== null ? points[hovered] : null;

  return (
    <div className="flex flex-col gap-2">
      <div ref={containerRef} className="relative w-full" style={{ height: HEIGHT }}>
        {width > 0 && (
          <svg
            width={width}
            height={HEIGHT}
            viewBox={`0 0 ${width} ${HEIGHT}`}
            className="block overflow-visible tabular-nums"
            role="group"
            aria-label={
              selected
                ? `Gasto por mes. Mes seleccionado: ${monthLabel(selected.month)}, ${formatCurrency(selected.total)}`
                : "Gasto por mes"
            }
          >
            <defs>
              {(["bar", "bar-selected"] as const).map((kind) => (
                <pattern
                  key={kind}
                  id={`${patternId}-${kind}`}
                  width={4}
                  height={4}
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <rect width={2} height={4} fill={`var(--color-chart-${kind})`} />
                </pattern>
              ))}
            </defs>

            {ticks.map((v) => (
              <g key={v}>
                <line
                  x1={PAD.left}
                  x2={width - PAD.right}
                  y1={y(v)}
                  y2={y(v)}
                  stroke={v === 0 ? "var(--color-border)" : "var(--color-chart-grid)"}
                  strokeWidth={1}
                />
                <text x={PAD.left - 6} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--color-muted)">
                  {v === 0 ? "0" : `${WHOLE_EUROS.format(v)} €`}
                </text>
              </g>
            ))}

            {points.map((point, i) => {
              const isSelected = i === selectedIndex;
              const kind = isSelected ? "bar-selected" : "bar";
              const cx = PAD.left + slot * i + slot / 2;
              const h = point.total > 0 ? Math.max(2, (point.total / top) * innerH) : 0;
              const x0 = cx - barW / 2;
              const showYear = i === 0 || point.month.endsWith("-01");
              return (
                <g
                  key={point.month}
                  role="button"
                  tabIndex={isSelected || (selectedIndex < 0 && i === points.length - 1) ? 0 : -1}
                  data-selected={isSelected}
                  aria-current={isSelected ? "date" : undefined}
                  aria-label={`${monthLabel(point.month)}: ${formatCurrency(point.total)}${point.isCurrent ? " (en curso)" : ""}`}
                  className="cursor-pointer outline-none [&:focus-visible_.focus-ring]:stroke-[var(--color-focus)]"
                  onClick={() => goTo(i)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      goTo(i, true);
                    } else if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      goTo(i - 1, true);
                    } else if (e.key === "ArrowRight") {
                      e.preventDefault();
                      goTo(i + 1, true);
                    }
                  }}
                  onPointerEnter={(e) => e.pointerType === "mouse" && setHovered(i)}
                  onPointerLeave={() => setHovered(null)}
                >
                  {/* Zona táctil: toda la columna, más grande que la barra. */}
                  <rect x={PAD.left + slot * i} y={PAD.top - 18} width={slot} height={innerH + 18 + 26} fill="transparent" />
                  {h > 0 && (
                    <path
                      d={barPath(x0, baseline, barW, h)}
                      fill={point.isCurrent ? `url(#${patternId}-${kind})` : `var(--color-chart-${kind})`}
                      stroke={point.isCurrent ? `var(--color-chart-${kind})` : "none"}
                      strokeWidth={point.isCurrent ? 1 : 0}
                    />
                  )}
                  <rect
                    className="focus-ring"
                    x={x0 - 3}
                    y={baseline - h - 3}
                    width={barW + 6}
                    height={h + 3}
                    rx={5}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={2}
                  />
                  <text
                    x={cx}
                    y={HEIGHT - PAD.bottom + 16}
                    textAnchor="middle"
                    fontSize={11}
                    fontWeight={isSelected ? 600 : 400}
                    fill={isSelected ? "var(--color-text)" : "var(--color-muted)"}
                  >
                    {shortLabels ? monthName(point.month).slice(0, 3) : monthName(point.month).charAt(0).toUpperCase()}
                  </text>
                  {showYear && (
                    <text x={cx} y={HEIGHT - PAD.bottom + 30} textAnchor="middle" fontSize={10} fill="var(--color-muted)">
                      {point.month.slice(0, 4)}
                    </text>
                  )}
                </g>
              );
            })}

            {average !== null && (
              <line
                x1={PAD.left}
                x2={width - PAD.right}
                y1={y(average)}
                y2={y(average)}
                stroke="var(--color-muted)"
                strokeWidth={1}
                strokeDasharray="4 3"
                pointerEvents="none"
              />
            )}

            <line
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y(reference)}
              y2={y(reference)}
              stroke="var(--color-chart-reference)"
              strokeWidth={3}
              strokeDasharray="10 6"
              pointerEvents="none"
            />

            {selected && (
              <g pointerEvents="none" aria-hidden="true">
                <rect
                  x={valueX - valueWidth / 2 - 3}
                  y={valueY - 12}
                  width={valueWidth + 6}
                  height={16}
                  rx={4}
                  fill="var(--color-surface)"
                />
                <text x={valueX} y={valueY} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--color-text)">
                  {valueText}
                </text>
              </g>
            )}
          </svg>
        )}

        {hoveredPoint && hovered !== null && (
          <div
            className="absolute pointer-events-none z-10 rounded-lg px-2 py-1.5 text-[12px] leading-snug whitespace-nowrap tabular-nums bg-[var(--color-text)] text-[var(--color-surface)] -translate-x-1/2 -translate-y-full"
            style={{
              left: Math.min(Math.max(PAD.left + slot * hovered + slot / 2, 70), width - 70),
              top: y(hoveredPoint.total) - 6,
            }}
          >
            <b className="font-semibold">{monthLabel(hoveredPoint.month)}</b>
            {hoveredPoint.isCurrent ? " · en curso" : ""}
            <br />
            {formatCurrency(hoveredPoint.total)} · {hoveredPoint.tickets} ticket{hoveredPoint.tickets === 1 ? "" : "s"}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <p className="flex items-center gap-2 text-[13px] tabular-nums">
          <svg width={26} height={4} aria-hidden="true" className="shrink-0">
            <line x1={0} x2={26} y1={2} y2={2} stroke="var(--color-chart-reference)" strokeWidth={3} strokeDasharray="10 6" />
          </svg>
          <span aria-live="polite">
            Media INE {INE_FOOD_REFERENCE.region}, {peopleLabel(householdSize)}:{" "}
            <b className="font-semibold">{formatCurrency(reference)}</b> al mes
          </span>
        </p>
        <Select
          label="Personas en casa"
          value={householdSize}
          onChange={(e) => {
            const size = Number(e.target.value);
            setHouseholdSize(size);
            saveHouseholdSize(homeId, size);
          }}
          helpText={`${formatCurrency(ineMonthlyReference(1))} por persona y mes en alimentos y bebidas no alcohólicas. INE, Encuesta de Presupuestos Familiares ${INE_FOOD_REFERENCE.year} (publicada el ${INE_FOOD_REFERENCE.publishedOn}).`}
        >
          {Array.from({ length: MAX_HOUSEHOLD_SIZE }, (_, i) => i + 1).map((size) => (
            <option key={size} value={size}>
              {peopleLabel(size)}
            </option>
          ))}
        </Select>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-[var(--color-muted)]">
        {points.some((p) => p.isCurrent) ? (
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="w-3 h-3 rounded-[3px] border border-[var(--color-chart-bar)] bg-[repeating-linear-gradient(135deg,var(--color-chart-bar)_0_2px,transparent_2px_4px)]"
            />
            Mes en curso
          </span>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={() => setShowTable((v) => !v)}
          aria-expanded={showTable}
          className="font-medium text-[var(--color-primary-text)] underline underline-offset-[3px] py-1"
        >
          {showTable ? "Ocultar tabla" : "Ver como tabla"}
        </button>
      </div>

      {showTable && (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] tabular-nums">
            <thead>
              <tr className="text-[var(--color-muted)]">
                <th className="text-left font-medium py-1.5 border-b border-[var(--color-border)]">Mes</th>
                <th className="w-20 px-3 text-center font-medium py-1.5 border-b border-[var(--color-border)]">Tickets</th>
                <th className="pl-4 text-right font-medium py-1.5 whitespace-nowrap border-b border-[var(--color-border)]">Gasto</th>
              </tr>
            </thead>
            <tbody>
              {points.map((point) => (
                <tr key={point.month} className={point.month === selectedMonth ? "font-semibold" : undefined}>
                  <td className="py-1.5 border-b border-[var(--color-border)]">
                    {monthLabel(point.month)}
                    {point.isCurrent ? " (en curso)" : ""}
                  </td>
                  <td className="w-20 px-3 text-center py-1.5 border-b border-[var(--color-border)]">{point.tickets}</td>
                  <td className="pl-4 text-right py-1.5 whitespace-nowrap border-b border-[var(--color-border)]">{formatCurrency(point.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
