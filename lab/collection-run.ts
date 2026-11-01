// Colección de tickets externa. Ver lab/README.md.
//   Inventario y plan, sin escribir:  npx vitest run --config lab/vitest.collection.config.ts
//   Guardar el informe global:        LAB_WRITE_REPORT=1 npx vitest run --config lab/vitest.collection.config.ts
//   Interpretar (solo autorizados):   LAB_TICKETS=<ids|carpetas|all> LAB_OPENAI_RUN=1 npx vitest run --config lab/vitest.collection.config.ts
// No usa Supabase. Lee de .env.local solo la configuración de IA y del laboratorio.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { spentUsd, type BudgetLedger } from "@/lib/ticket-ai/budget";
import { createTicketAIProviderFromEnv } from "@/lib/ticket-ai/providers";
import { estimateOpenAICostUsd, openAICallReserveUsd } from "@/lib/ticket-ai/providers/openai-pricing";
import {
  buildGlobalReport,
  duplicateIds,
  labTimestamp,
  LAB_PREFIX,
  promptVersion,
  readAuthorizedIds,
  runCollectionTicket,
  scanCollection,
  selectTickets,
  summarizeEntry,
  writeLabFile,
} from "./collection";

const AUTHORIZED_MODEL = "gpt-6-luna";
const BUDGET_USD = 3;
const LOCAL_DIR = path.resolve(__dirname, "tickets");
// El mismo registro de gasto de los primeros tickets: nunca se reinicia.
const LEDGER_PATH = path.join(LOCAL_DIR, "openai-ledger.json");
const AUTHORIZED_PATH = path.join(LOCAL_DIR, "collection-authorized.json");

function readLocalEnv(): Record<string, string | undefined> {
  const wanted = ["OPENAI_API_KEY", "TICKET_AI_PROVIDER", "TICKET_AI_MODEL", "LAB_COLLECTION_DIR"];
  const file = path.resolve(__dirname, "../.env.local");
  const env: Record<string, string | undefined> = {};
  if (!existsSync(file)) return env;
  for (const line of readFileSync(file, "utf-8").split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index < 0 || line.trimStart().startsWith("#")) continue;
    const key = line.slice(0, index).trim();
    if (wanted.includes(key)) env[key] = line.slice(index + 1).trim().replace(/^["']|["']$/g, "");
  }
  return env;
}

function readLedger(): BudgetLedger {
  return existsSync(LEDGER_PATH)
    ? (JSON.parse(readFileSync(LEDGER_PATH, "utf-8")) as BudgetLedger)
    : { budget_usd: BUDGET_USD, attempts: [] };
}

it("colección de tickets", async () => {
  const env = readLocalEnv();
  const root = env.LAB_COLLECTION_DIR;
  if (!root || !existsSync(root)) {
    console.log("Falta LAB_COLLECTION_DIR en .env.local, o la carpeta no existe.");
    expect(process.env.LAB_OPENAI_RUN).not.toBe("1");
    return;
  }

  const entries = scanCollection(root);
  const duplicates = duplicateIds(entries);
  const version = promptVersion();
  const today = new Date().toISOString().slice(0, 10);
  const summaries = entries.map((entry) => summarizeEntry(entry, today));
  const authorized = readAuthorizedIds(AUTHORIZED_PATH);
  const ledger = readLedger();
  const reserve = openAICallReserveUsd(AUTHORIZED_MODEL);

  console.log(`Carpetas: ${entries.length}; válidas: ${entries.filter((e) => e.problems.length === 0).length}; PDF repetidos: ${duplicates.length}`);
  console.log(`Instrucciones: ${version}; autorizados para envío: ${authorized.length}`);
  console.log(`Gasto acumulado: ${spentUsd(ledger).toFixed(4)} de ${ledger.budget_usd} USD; reserva por llamada: ${reserve.toFixed(4)} USD`);
  for (const summary of summaries) {
    console.log(`  ${summary.id}  ${summary.group}  ${summary.pdf_kind.padEnd(9)} ${String(summary.lines).padStart(2)} lín.  ${summary.folder}`);
  }
  for (const entry of entries) for (const problem of entry.problems) console.log(`  PROBLEMA ${entry.folder}: ${problem}`);

  if (process.env.LAB_WRITE_REPORT === "1") {
    const now = new Date();
    const file = writeLabFile(root, `${LAB_PREFIX}INFORME_GLOBAL_${labTimestamp(now)}.md`, buildGlobalReport(summaries, version, now));
    console.log(`\nInforme guardado: ${path.basename(file)}`);
  }

  const selected = selectTickets(entries, process.env.LAB_TICKETS);
  if (selected.length === 0) return;

  console.log(`\nSeleccionados: ${selected.length}; reserva máxima: ${(selected.length * reserve).toFixed(4)} USD`);
  const blocked = selected.filter((entry) => !authorized.includes(entry.id));
  if (blocked.length > 0) console.log(`Sin autorización de envío: ${blocked.map((entry) => entry.folder).join(", ")}`);

  if (process.env.LAB_OPENAI_RUN !== "1") {
    console.log("Sin LAB_OPENAI_RUN=1 no se llama a la API.");
    return;
  }
  if (duplicates.length > 0) throw new Error("Hay PDF repetidos: el identificador sería ambiguo.");
  if (env.TICKET_AI_MODEL !== AUTHORIZED_MODEL) throw new Error(`TICKET_AI_MODEL debe ser ${AUTHORIZED_MODEL}.`);

  const provider = createTicketAIProviderFromEnv(env);
  if (!provider) throw new Error("Proveedor sin configurar.");

  for (const entry of selected) {
    const result = await runCollectionTicket({
      entry,
      provider,
      model: AUTHORIZED_MODEL,
      version,
      ledger,
      saveLedger: (current) => writeFileSync(LEDGER_PATH, JSON.stringify(current, null, 2)),
      authorizedIds: authorized,
      reserveUsd: reserve,
      estimateCost: (usage) => estimateOpenAICostUsd(AUTHORIZED_MODEL, usage),
    });
    console.log(
      result.status === "done"
        ? `${entry.folder}: ${result.outcome}, ${result.reconciliation ?? "-"}; cabecera ${result.headerOk ? "ok" : "CON DIFERENCIAS"}; líneas ${result.linesCorrect ?? "?"}/${result.linesExpected ?? "?"}; ${result.usage?.inputTokens ?? "?"}+${result.usage?.outputTokens ?? "?"} tokens; ${result.costUsd?.toFixed(6)} USD; ${result.latencyMs} ms; error: ${result.technicalError ?? "ninguno"}`
        : `${entry.folder}: ${result.status}. ${result.reason}`
    );
    // Un problema de configuración, cuenta o saldo afectaría a todos: se detiene.
    if (result.status === "done" && result.outcome === "provider_failed") {
      console.log("Detenido: el proveedor ha fallado y no se envían más tickets.");
      break;
    }
  }
  console.log(`\nGasto acumulado estimado: ${spentUsd(ledger).toFixed(6)} de ${ledger.budget_usd} USD`);
});
