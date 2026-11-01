// Prueba real con OpenAI, solo de laboratorio. Ver lab/README.md.
//   Verificación, sin consumir tokens: npx vitest run --config lab/vitest.openai.config.ts
//   Interpretar:                       LAB_OPENAI_RUN=1 npx vitest run --config lab/vitest.openai.config.ts
//   Segundo intento justificado:       añadir LAB_OPENAI_RETRY=ticket-01
// No usa Supabase. Lee de .env.local solo las tres variables de IA. Lo generado queda
// en lab/tickets/, excluido de Git, y por pantalla solo salen cifras.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { hasPdfSignature, sha256Hex } from "@/lib/receipt-import/pdf";
import { budgetBlock, reserveAttempt, settleAttempt, spentUsd, type BudgetLedger } from "@/lib/ticket-ai/budget";
import { compareWithReference } from "@/lib/ticket-ai/compare";
import { interpretTicket } from "@/lib/ticket-ai/interpret";
import { createTicketAIProviderFromEnv } from "@/lib/ticket-ai/providers";
import { estimateOpenAICostUsd, openAICallReserveUsd } from "@/lib/ticket-ai/providers/openai-pricing";
import type { TicketAIProvider } from "@/lib/ticket-ai/types";

const AUTHORIZED_TICKETS = ["ticket-01", "ticket-02"];
const AUTHORIZED_MODEL = "gpt-6-luna";
const BUDGET_USD = 3;
const TICKETS_DIR = path.resolve(__dirname, "tickets");
const LEDGER_PATH = path.join(TICKETS_DIR, "openai-ledger.json");

function readAiEnv(): Record<string, string | undefined> {
  const wanted = ["OPENAI_API_KEY", "TICKET_AI_PROVIDER", "TICKET_AI_MODEL"];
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

function saveLedger(ledger: BudgetLedger) {
  writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2));
}

function pdfOf(ticket: string): string | null {
  const name = readdirSync(path.join(TICKETS_DIR, ticket)).find((f) => f.toLowerCase().endsWith(".pdf"));
  return name ? path.join(TICKETS_DIR, ticket, name) : null;
}

/** Solo comprueba acceso: esta consulta no consume tokens. */
async function modelAvailable(apiKey: string, model: string): Promise<string> {
  const response = await fetch(`https://api.openai.com/v1/models/${encodeURIComponent(model)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  return response.ok ? "disponible" : `HTTP ${response.status}`;
}

async function preflight(env: Record<string, string | undefined>): Promise<string[]> {
  const problems: string[] = [];
  const report = (label: string, value: string) => console.log(`  ${label}: ${value}`);

  report("OPENAI_API_KEY", env.OPENAI_API_KEY ? "configurada" : "FALTA");
  if (!env.OPENAI_API_KEY) problems.push("Falta OPENAI_API_KEY en .env.local.");
  report("TICKET_AI_PROVIDER", env.TICKET_AI_PROVIDER ?? "FALTA");
  if (env.TICKET_AI_PROVIDER !== "openai") problems.push("TICKET_AI_PROVIDER debe ser openai.");
  report("TICKET_AI_MODEL", env.TICKET_AI_MODEL ?? "FALTA");
  if (env.TICKET_AI_MODEL !== AUTHORIZED_MODEL) problems.push(`TICKET_AI_MODEL debe ser ${AUTHORIZED_MODEL}.`);

  for (const ticket of AUTHORIZED_TICKETS) {
    const pdf = pdfOf(ticket);
    const valid = pdf !== null && hasPdfSignature(new Uint8Array(readFileSync(pdf)).subarray(0, 5));
    const hasReference = existsSync(path.join(TICKETS_DIR, ticket, "reference.json"));
    report(ticket, `PDF ${valid ? "válido" : "NO VÁLIDO"}, referencia ${hasReference ? "lista" : "FALTA"}`);
    if (!valid) problems.push(`${ticket}: PDF no válido o ausente.`);
    if (!hasReference) problems.push(`${ticket}: falta la referencia.`);
  }

  const ledger = readLedger();
  const reserve = openAICallReserveUsd(AUTHORIZED_MODEL);
  report("Presupuesto", `${spentUsd(ledger).toFixed(4)} de ${ledger.budget_usd} USD; reserva por llamada ${reserve.toFixed(4)} USD`);

  if (env.OPENAI_API_KEY && env.TICKET_AI_MODEL) {
    const availability = await modelAvailable(env.OPENAI_API_KEY, env.TICKET_AI_MODEL);
    report("Modelo", availability);
    if (availability !== "disponible") problems.push(`Modelo no disponible en la cuenta (${availability}). No se sustituye.`);
  }
  return problems;
}

/** Captura la salida y el error técnico sin cambiar el comportamiento del proveedor. */
function capturing(provider: TicketAIProvider) {
  const captured: { output?: unknown; error?: string } = {};
  const wrapped: TicketAIProvider = {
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
  };
  return { wrapped, captured };
}

it("interpretación real con OpenAI (solo con LAB_OPENAI_RUN=1)", async () => {
  const env = readAiEnv();
  console.log("Verificación previa:");
  const problems = await preflight(env);
  if (problems.length > 0) {
    console.log(`\nNo se puede continuar:\n- ${problems.join("\n- ")}`);
    expect(process.env.LAB_OPENAI_RUN).not.toBe("1");
    return;
  }
  if (process.env.LAB_OPENAI_RUN !== "1") {
    console.log("\nTodo listo. Sin LAB_OPENAI_RUN=1 no se llama a la API.");
    return;
  }

  const provider = createTicketAIProviderFromEnv(env);
  if (!provider) throw new Error("Proveedor sin configurar.");
  const reserve = openAICallReserveUsd(AUTHORIZED_MODEL);

  for (const ticket of AUTHORIZED_TICKETS) {
    const ledger = readLedger();
    const previous = ledger.attempts.filter((a) => a.ticket === ticket).length;
    if (previous > 0 && process.env.LAB_OPENAI_RETRY !== ticket) {
      console.log(`\n${ticket}: ya interpretado; no se repite sin una justificación.`);
      continue;
    }
    const block = budgetBlock(ledger, ticket, reserve);
    if (block) {
      console.log(`\n${ticket}: detenido. ${block}`);
      continue;
    }

    const dir = path.join(TICKETS_DIR, ticket);
    const pdfPath = pdfOf(ticket)!;
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const reference = JSON.parse(readFileSync(path.join(dir, "reference.json"), "utf-8"));

    // Se apunta antes de llamar: si el proceso se interrumpe, también cuenta.
    const attempt = reserveAttempt(ledger, ticket, reserve, new Date());
    saveLedger(ledger);

    const { wrapped, captured } = capturing(provider);
    const result = await interpretTicket({
      file: { name: path.basename(pdfPath), type: "application/pdf", bytes },
      provider: wrapped,
      timeoutMs: 180_000,
    });

    const cost = result.run.usage ? estimateOpenAICostUsd(AUTHORIZED_MODEL, result.run.usage) : reserve;
    if (result.run.usage) settleAttempt(attempt, cost);
    saveLedger(ledger);

    const comparison = captured.output ? compareWithReference(captured.output, reference) : null;
    const run = previous + 1;
    writeFileSync(
      path.join(dir, `openai-run-${run}.json`),
      JSON.stringify(
        {
          document_hash: await sha256Hex(bytes),
          run: result.run,
          estimated_cost_usd: cost,
          technical_error: captured.error ?? null,
          outcome: result.outcome,
          reconciliation: result.reconciliation
            ? { status: result.reconciliation.status, totals: result.reconciliation.totals, findings: result.reconciliation.findings }
            : null,
          comparison,
          generated: captured.output ?? null,
        },
        null,
        2
      )
    );

    console.log(`\n${ticket} (intento ${run}): ${result.outcome}`);
    console.log(`  Conciliación: ${result.reconciliation?.status ?? "-"}`);
    console.log(`  Error técnico: ${captured.error ?? "ninguno"}`);
    console.log(`  Tokens: ${result.run.usage?.inputTokens ?? "?"} entrada, ${result.run.usage?.outputTokens ?? "?"} salida`);
    console.log(`  Coste estimado: ${cost.toFixed(6)} USD; tiempo: ${result.run.latency_ms} ms`);
    if (comparison) {
      const { differences, interpretive_differences: interpretive, lines_missing: missing, lines_extra: extra, ...numbers } = comparison;
      console.log(`  ${JSON.stringify(numbers)}`);
      console.log(`  Faltan ${missing.length}, sobran ${extra.length}, diferencias ${differences.length}, de interpretación ${interpretive.length}`);
    }
  }

  console.log(`\nGasto acumulado estimado: ${spentUsd(readLedger()).toFixed(6)} de ${BUDGET_USD} USD`);
});
