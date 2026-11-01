// PDF -> proveedor -> contrato -> conciliación. Devuelve un resultado y no escribe
// en ningún sitio: crear el ticket es un paso posterior. Todavía no lo usa la app.
import { checkReceiptPdf, sha256Hex } from "@/lib/receipt-import/pdf";
import { reconcileReceipt, type ReconcileResult } from "@/lib/receipt-import/reconcile";
import { TicketAIError, type TicketAIErrorCode, type TicketAIProvider, type TicketAIUsage } from "./types";

export const TICKET_CONTRACT_VERSION = "1.1";
const DEFAULT_TIMEOUT_MS = 120_000;

export type TicketInterpretationOutcome =
  | "ready_for_review"
  | "invalid_document"
  | "provider_failed"
  | "invalid_output";

/** Datos de cada ejecución, para registrar coste y tiempos en un paso posterior. */
export interface TicketAIRun {
  document_hash: string | null;
  contract_version: string;
  provider: string;
  model: string | null;
  usage: TicketAIUsage | null;
  latency_ms: number;
  outcome: TicketInterpretationOutcome;
  error_code: TicketAIErrorCode | null;
}

export interface TicketInterpretation {
  outcome: TicketInterpretationOutcome;
  /** Mensaje para el usuario; nunca el texto de error del proveedor. */
  message: string | null;
  reconciliation: ReconcileResult | null;
  run: TicketAIRun;
}

const PROVIDER_ERROR_MESSAGES: Record<TicketAIErrorCode, string> = {
  timeout: "La interpretación del ticket ha tardado demasiado. Inténtalo de nuevo.",
  rate_limited: "El servicio de interpretación está saturado. Inténtalo más tarde.",
  unavailable: "El servicio de interpretación no está disponible. Inténtalo más tarde.",
  refused: "El servicio no ha podido interpretar este ticket.",
  invalid_response: "El servicio ha devuelto una respuesta no válida.",
  not_configured: "El servicio de interpretación no está bien configurado.",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * El origen lo fija el servidor, nunca el proveedor: si pudiera elegir el hash,
 * podría saltarse la detección de duplicados. El resto de la salida se valida
 * después (un home_id, por ejemplo, invalida el ticket).
 */
function withServerSource(output: Record<string, unknown>, hash: string, providerName: string, fileName: string) {
  return {
    ...output,
    source: {
      channel: "AI",
      provider: providerName,
      provider_message_id: null,
      attachment_filename: fileName,
      original_document_hash: hash,
    },
  };
}

export async function interpretTicket({
  file,
  provider,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: {
  file: { name: string; type: string; bytes: Uint8Array };
  provider: TicketAIProvider;
  timeoutMs?: number;
}): Promise<TicketInterpretation> {
  const startedAt = Date.now();
  const run: TicketAIRun = {
    document_hash: null,
    contract_version: TICKET_CONTRACT_VERSION,
    provider: provider.name,
    model: null,
    usage: null,
    latency_ms: 0,
    outcome: "invalid_document",
    error_code: null,
  };
  const finish = (
    outcome: TicketInterpretationOutcome,
    message: string | null,
    reconciliation: ReconcileResult | null = null
  ): TicketInterpretation => {
    run.outcome = outcome;
    run.latency_ms = Date.now() - startedAt;
    return { outcome, message, reconciliation, run };
  };

  // Antes de gastar nada: un archivo no válido nunca llega al proveedor.
  const documentError = checkReceiptPdf(
    { name: file.name, type: file.type, size: file.bytes.length },
    file.bytes.subarray(0, 5)
  );
  if (documentError) return finish("invalid_document", documentError);

  const hash = await sha256Hex(file.bytes);
  run.document_hash = hash;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TicketAIError("timeout"));
    }, timeoutMs);
  });

  let output: unknown;
  try {
    const extraction = await Promise.race([
      provider.extract({ pdf: file.bytes, contractVersion: TICKET_CONTRACT_VERSION, signal: controller.signal }),
      timeout,
    ]);
    output = extraction.output;
    run.model = extraction.model;
    run.usage = extraction.usage;
  } catch (error) {
    const code = error instanceof TicketAIError ? error.code : "unavailable";
    run.error_code = code;
    return finish("provider_failed", PROVIDER_ERROR_MESSAGES[code]);
  } finally {
    clearTimeout(timer);
  }

  if (!isRecord(output)) {
    run.error_code = "invalid_response";
    return finish("invalid_output", PROVIDER_ERROR_MESSAGES.invalid_response);
  }

  const reconciliation = reconcileReceipt(withServerSource(output, hash, provider.name, file.name));
  if (reconciliation.status === "invalid") {
    return finish("invalid_output", "El ticket interpretado no supera la validación.", reconciliation);
  }
  return finish("ready_for_review", null, reconciliation);
}
