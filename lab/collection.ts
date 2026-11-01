// Colección de tickets fuera del repositorio. Los originales son de solo lectura: lo
// único que este módulo escribe son archivos nuevos MD_LAB_*, y nunca sobrescribe.
// La ruta llega por configuración local (LAB_COLLECTION_DIR); no hay rutas en el código.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { hasPdfSignature } from "@/lib/receipt-import/pdf";
import { RECEIPT_IMPORT_SCHEMA } from "@/lib/receipt-import/types";
import { reconcileReceipt } from "@/lib/receipt-import/reconcile";
import { validateReceiptImport } from "@/lib/receipt-import/validate";
import { budgetBlock, reserveAttempt, settleAttempt, type BudgetLedger } from "@/lib/ticket-ai/budget";
import { compareNormalized } from "@/lib/ticket-ai/compare-normalized";
import { interpretTicket } from "@/lib/ticket-ai/interpret";
import { TICKET_INSTRUCTIONS, TICKET_JSON_SCHEMA } from "@/lib/ticket-ai/ticket-schema";
import type { TicketAIProvider, TicketAIUsage } from "@/lib/ticket-ai/types";

export const LAB_PREFIX = "MD_LAB_";

export type PdfKind = "texto" | "escaneado" | "mixto" | "desconocido";

export interface CollectionEntry {
  /** Identificador estable: primeros 12 caracteres del hash del PDF. */
  id: string;
  sha256: string | null;
  folder: string;
  folderPath: string;
  pdfName: string | null;
  referenceName: string | null;
  problems: string[];
}

function isLabFile(name: string): boolean {
  return name.startsWith(LAB_PREFIX);
}

export function scanCollection(root: string): CollectionEntry[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((folder) => {
      const folderPath = path.join(root, folder);
      const files = readdirSync(folderPath).filter((name) => !isLabFile(name));
      const pdfs = files.filter((name) => name.toLowerCase().endsWith(".pdf"));
      const jsons = files.filter((name) => name.toLowerCase().endsWith(".json"));
      const problems: string[] = [];

      if (pdfs.length !== 1) problems.push(`Se esperaba 1 PDF y hay ${pdfs.length}.`);

      let sha256: string | null = null;
      if (pdfs.length === 1) {
        const bytes = readFileSync(path.join(folderPath, pdfs[0]));
        sha256 = createHash("sha256").update(bytes).digest("hex");
        if (!hasPdfSignature(bytes.subarray(0, 5))) problems.push("El PDF no tiene una firma válida.");
      }

      // Referencia: el único JSON con el esquema del contrato. Si hay varios, no se elige.
      const candidates = jsons.filter((name) => {
        try {
          const data = JSON.parse(readFileSync(path.join(folderPath, name), "utf-8").replace(/^﻿/, ""));
          return data?.schema === RECEIPT_IMPORT_SCHEMA;
        } catch {
          return false;
        }
      });
      if (candidates.length !== 1) problems.push(`Se esperaba 1 JSON de referencia y hay ${candidates.length}.`);

      return {
        id: sha256 ? sha256.slice(0, 12) : `sin-pdf-${folder}`,
        sha256,
        folder,
        folderPath,
        pdfName: pdfs.length === 1 ? pdfs[0] : null,
        referenceName: candidates.length === 1 ? candidates[0] : null,
        problems,
      };
    });
}

/** Un PDF repetido en dos carpetas haría ambiguo el identificador. */
export function duplicateIds(entries: CollectionEntry[]): string[] {
  const seen = new Map<string, number>();
  for (const entry of entries) seen.set(entry.id, (seen.get(entry.id) ?? 0) + 1);
  return [...seen.entries()].filter(([, count]) => count > 1).map(([id]) => id);
}

/** "all", o una lista separada por comas de identificadores o nombres de carpeta. */
export function selectTickets(entries: CollectionEntry[], selector: string | undefined): CollectionEntry[] {
  const wanted = (selector ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  if (wanted.length === 0) return [];
  if (wanted.length === 1 && wanted[0] === "all") return entries;

  return wanted.map((item) => {
    const match = entries.find((entry) => entry.id === item || entry.folder === item);
    if (!match) throw new Error(`Ticket desconocido: ${item}`);
    return match;
  });
}

/**
 * Único punto de escritura en la colección. Exige el prefijo, impide salir de la
 * carpeta y crea siempre un archivo nuevo: si el nombre existe, genera otra versión.
 */
export function writeLabFile(folderPath: string, name: string, content: string): string {
  if (name !== path.basename(name) || !isLabFile(name)) {
    throw new Error(`Nombre no permitido en la colección: ${name}`);
  }
  const { name: stem, ext } = path.parse(name);
  for (let version = 1; version < 1000; version++) {
    const candidate = version === 1 ? `${stem}${ext}` : `${stem}_v${version}${ext}`;
    const target = path.join(folderPath, candidate);
    try {
      writeFileSync(target, content, { flag: "wx" });
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error(`Demasiadas versiones de ${name}`);
}

export function labTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/** Huella de lo que se pide a la IA: identifica cada versión de las instrucciones. */
export function promptVersion(): string {
  return createHash("sha256")
    .update(TICKET_INSTRUCTIONS)
    .update(JSON.stringify(TICKET_JSON_SCHEMA))
    .digest("hex")
    .slice(0, 12);
}

/** Estructura interna del PDF, sin extraer contenido. Es una inferencia, no una lectura. */
export function pdfKind(bytes: Buffer): PdfKind {
  const latin = bytes.toString("latin1");
  const images = (latin.match(/\/Subtype\s*\/Image/g) ?? []).length;
  const fonts = (latin.match(/\/Type\s*\/Font\b/g) ?? []).length;
  let hasText = false;
  let position = 0;
  while (!hasText && (position = latin.indexOf("stream", position)) !== -1) {
    if (latin.slice(position - 3, position) === "end") {
      position += 6;
      continue;
    }
    let start = position + 6;
    if (latin[start] === "\r") start++;
    if (latin[start] === "\n") start++;
    const end = latin.indexOf("endstream", start);
    if (end < 0) break;
    try {
      hasText = /\bBT\b[\s\S]*\bT[jJ]\b/.test(inflateSync(bytes.subarray(start, end)).toString("latin1"));
    } catch {
      hasText = /\bBT\b[\s\S]*\bT[jJ]\b/.test(latin.slice(start, end));
    }
    position = end + 9;
  }
  if (!hasText) return images > 0 ? "escaneado" : "desconocido";
  // Una sola imagen a página completa con una fuente: escaneado con capa de texto.
  if (images === 1 && fonts <= 1) return "escaneado";
  return images > 1 ? "texto" : images === 0 ? "texto" : "mixto";
}

export type TicketGroup = "A" | "B" | "C";

export interface TicketSummary {
  id: string;
  folder: string;
  supermarket: string | null;
  date: string | null;
  total: number | null;
  lines: number;
  pdf_kind: PdfKind;
  has_discount: boolean;
  has_void_or_return: boolean;
  weight_lines: number;
  multi_unit_lines: number;
  import_ok: boolean;
  reconcile_status: string;
  group: TicketGroup;
  problems: string[];
}

const DISCOUNT_WORDS = /descuent|promoci|oferta|cup[oó]n|precio especial|desc\.|promo /i;
const VOID_WORDS = /anulad|devoluc/i;

export function summarizeEntry(entry: CollectionEntry, today: string): TicketSummary {
  const pdfBytes = entry.pdfName ? readFileSync(path.join(entry.folderPath, entry.pdfName)) : null;
  const kind = pdfBytes ? pdfKind(pdfBytes) : "desconocido";

  const base: TicketSummary = {
    id: entry.id,
    folder: entry.folder,
    supermarket: null,
    date: null,
    total: null,
    lines: 0,
    pdf_kind: kind,
    has_discount: false,
    has_void_or_return: false,
    weight_lines: 0,
    multi_unit_lines: 0,
    import_ok: false,
    reconcile_status: "sin referencia",
    group: "B",
    problems: entry.problems,
  };
  if (!entry.referenceName) return base;

  const data = JSON.parse(readFileSync(path.join(entry.folderPath, entry.referenceName), "utf-8").replace(/^﻿/, ""));
  const lines: Record<string, unknown>[] = Array.isArray(data.lines) ? data.lines : [];
  const texts = [
    ...lines.flatMap((line) => [String(line.raw_text ?? ""), String(line.notes ?? "")]),
    ...(Array.isArray(data.warnings) ? data.warnings.map((w: unknown) => String(w)) : []),
  ];
  // "PUNTS FÍSICS 0,00" se menciona solo para decir que no es un descuento.
  const hasDiscount = texts.some((text) => DISCOUNT_WORDS.test(text) && !/punts f[ií]sics/i.test(text));
  const hasVoid = texts.some((text) => VOID_WORDS.test(text));
  const weightLines = lines.filter(
    (line) => /\d\s*kg/i.test(String(line.raw_text ?? "")) || !Number.isInteger(line.purchase_quantity)
  ).length;
  const multi = lines.filter((line) => Number(line.units_per_pack) > 1 || Number(line.purchase_quantity) > 1).length;

  const group: TicketGroup = hasDiscount || hasVoid ? "C" : kind === "texto" && weightLines === 0 ? "A" : "B";

  return {
    ...base,
    supermarket: data.receipt?.supermarket ?? null,
    date: data.receipt?.purchase_date ?? null,
    total: data.receipt?.total ?? null,
    lines: lines.length,
    has_discount: hasDiscount,
    has_void_or_return: hasVoid,
    weight_lines: weightLines,
    multi_unit_lines: multi,
    import_ok: validateReceiptImport(data).ok,
    reconcile_status: reconcileReceipt(data, { today }).status,
    group,
  };
}

export function buildGlobalReport(summaries: TicketSummary[], version: string, now: Date): string {
  const count = (predicate: (s: TicketSummary) => boolean) => summaries.filter(predicate).length;
  const distribution = (key: (s: TicketSummary) => string) => {
    const totals = new Map<string, number>();
    for (const summary of summaries) totals.set(key(summary), (totals.get(key(summary)) ?? 0) + 1);
    return [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name}: ${n}`).join(" · ");
  };
  const valid = summaries.filter((s) => s.problems.length === 0);
  const rows = summaries.map(
    (s) =>
      `| ${s.folder} | \`${s.id}\` | ${s.supermarket ?? "—"} | ${s.date ?? "—"} | ${s.total ?? "—"} | ${s.lines} | ${s.pdf_kind} | ${s.group} | ${s.has_discount ? "sí" : ""} | ${s.has_void_or_return ? "sí" : ""} | ${s.weight_lines} | ${s.multi_unit_lines} | ${s.import_ok ? "sí" : "NO"} | ${s.reconcile_status} |`
  );
  const problems = summaries.flatMap((s) => s.problems.map((problem) => `- ${s.folder}: ${problem}`));

  return `# Informe global del laboratorio de tickets

Generado el ${now.toISOString()}. Versión de instrucciones: \`${version}\`. Sin llamadas a ninguna IA.

**Procedencia:** supermercado, fecha, total, líneas, descuentos y anulaciones salen de los JSON aprobados.
El tipo de PDF y el grupo son inferencias. No se ha comprobado ningún importe contra el PDF. Descuentos y
anulaciones se detectan por palabras en textos, notas y advertencias, así que puede faltar alguno.

## Resumen

1. Carpetas encontradas: ${summaries.length}
2. Pares PDF/JSON válidos: ${valid.length}
3. Supermercados: ${distribution((s) => s.supermarket ?? "sin dato")}
4. Tipo de PDF: ${distribution((s) => s.pdf_kind)}
5. Tickets con descuentos: ${count((s) => s.has_discount)}
6. Tickets con devoluciones o anulaciones: ${count((s) => s.has_void_or_return)}
7. Tickets con productos al peso: ${count((s) => s.weight_lines > 0)}
8. Incompatibles con el importador actual: ${count((s) => !s.import_ok)}
9. Grupos: ${distribution((s) => s.group)}

Compatibilidad con el contrato: todos los JSON siguen la convención 1.0. El peso real va en inventory_quantity y
los descuentos se integran en el importe de las líneas; el comparador lo trata como incompatibilidad de formato,
no como error de la IA.

## Tickets

| Carpeta | Id | Supermercado | Fecha | Total | Líneas | PDF | Grupo | Desc. | Anul. | Peso | Múlt. | Importador | Conciliación |
|---|---|---|---|---:|---:|---|---|---|---|---:|---:|---|---|
${rows.join("\n")}

## Problemas y acciones

${problems.length > 0 ? problems.join("\n") : "Sin problemas de estructura en la colección."}
`;
}

export interface TicketRunResult {
  ticket: string;
  status: "blocked" | "skipped" | "done";
  reason?: string;
  outcome?: string;
  usage?: TicketAIUsage | null;
  costUsd?: number;
  latencyMs?: number;
  reconciliation?: string;
  files?: string[];
  headerOk?: boolean;
  linesCorrect?: number;
  linesExpected?: number;
  technicalError?: string | null;
}

export interface RunTicketOptions {
  entry: CollectionEntry;
  provider: TicketAIProvider;
  model: string;
  version: string;
  ledger: BudgetLedger;
  saveLedger: (ledger: BudgetLedger) => void;
  authorizedIds: readonly string[];
  reserveUsd: number;
  estimateCost: (usage: TicketAIUsage) => number;
  now?: () => Date;
  timeoutMs?: number;
}

/** Interpreta un ticket autorizado y guarda el resultado. Antes de llamar, lo comprueba todo. */
export async function runCollectionTicket(options: RunTicketOptions): Promise<TicketRunResult> {
  const { entry, provider, model, version, ledger, saveLedger, authorizedIds, reserveUsd, estimateCost } = options;
  const now = options.now ?? (() => new Date());
  const ticket = entry.id;

  if (!authorizedIds.includes(entry.id)) {
    return { ticket, status: "blocked", reason: "Sin autorización expresa para enviar este ticket." };
  }
  if (entry.problems.length > 0 || !entry.pdfName || !entry.referenceName || !entry.sha256) {
    return { ticket, status: "blocked", reason: `Carpeta con problemas: ${entry.problems.join(" ")}` };
  }
  const block = budgetBlock(ledger, ticket, reserveUsd, { model, prompt_version: version });
  if (block) return { ticket, status: "blocked", reason: block };

  const pdfPath = path.join(entry.folderPath, entry.pdfName);
  const bytes = new Uint8Array(readFileSync(pdfPath));
  const reference = JSON.parse(readFileSync(path.join(entry.folderPath, entry.referenceName), "utf-8").replace(/^﻿/, ""));

  // Se apunta antes de llamar: si el proceso se interrumpe, también cuenta.
  const attempt = reserveAttempt(ledger, ticket, reserveUsd, now(), { model, prompt_version: version });
  saveLedger(ledger);

  const captured: { output?: unknown; error?: string } = {};
  const result = await interpretTicket({
    file: { name: entry.pdfName, type: "application/pdf", bytes },
    provider: {
      name: provider.name,
      async extract(input) {
        try {
          const extraction = await provider.extract(input);
          captured.output = extraction.output;
          return extraction;
        } catch (error) {
          captured.error = (error as Error).message;
          throw error;
        }
      },
    },
    timeoutMs: options.timeoutMs ?? 300_000,
  });

  const cost = result.run.usage ? estimateCost(result.run.usage) : reserveUsd;
  if (result.run.usage) settleAttempt(attempt, cost);
  saveLedger(ledger);

  const comparison = captured.output ? compareNormalized(captured.output, reference) : null;
  const stamp = labTimestamp(now());
  const files = [
    writeLabFile(
      entry.folderPath,
      `${LAB_PREFIX}RESULTADO_${stamp}.json`,
      JSON.stringify(
        {
          ticket,
          document_hash: entry.sha256,
          folder: entry.folder,
          provider: result.run.provider,
          model: result.run.model ?? model,
          prompt_version: version,
          contract_version: result.run.contract_version,
          usage: result.run.usage,
          estimated_cost_usd: cost,
          latency_ms: result.run.latency_ms,
          outcome: result.outcome,
          technical_error: captured.error ?? null,
          reconciliation: result.reconciliation
            ? { status: result.reconciliation.status, totals: result.reconciliation.totals, findings: result.reconciliation.findings }
            : null,
          generated: captured.output ?? null,
        },
        null,
        2
      )
    ),
  ];
  if (comparison) {
    files.push(
      writeLabFile(
        entry.folderPath,
        `${LAB_PREFIX}COMPARACION_${stamp}.json`,
        JSON.stringify({ ticket, reference: entry.referenceName, model, prompt_version: version, ...comparison }, null, 2)
      )
    );
  }

  return {
    ticket,
    status: "done",
    outcome: result.outcome,
    usage: result.run.usage,
    costUsd: cost,
    latencyMs: result.run.latency_ms,
    reconciliation: result.reconciliation?.status,
    files,
    headerOk: comparison ? comparison.header.supermarket_ok && comparison.header.date_ok && comparison.header.total_ok : undefined,
    linesCorrect: comparison?.lines.correct,
    linesExpected: comparison?.lines.expected,
    technicalError: captured.error ?? null,
  };
}

/** Lista local de tickets autorizados. Sin el archivo, no se autoriza ninguno. */
export function readAuthorizedIds(file: string): string[] {
  if (!existsSync(file) || !statSync(file).isFile()) return [];
  const data = JSON.parse(readFileSync(file, "utf-8")) as { ids?: unknown };
  return Array.isArray(data.ids) ? data.ids.filter((id): id is string => typeof id === "string") : [];
}
