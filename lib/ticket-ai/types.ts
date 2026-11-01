// Motor de interpretación de tickets, independiente del proveedor de IA. Un
// proveedor solo convierte un PDF en una salida sin validar: no conoce Supabase,
// ni la Casa, ni el importador. Ver docs/TICKET_AI_ARCHITECTURE.md.

export interface TicketAIInput {
  pdf: Uint8Array;
  /** Versión del contrato receipt_interpretation_v1 que se pide devolver. */
  contractVersion: string;
  /** Se aborta al agotar el tiempo: el proveedor debe dejar de trabajar. */
  signal: AbortSignal;
}

export interface TicketAIUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface TicketAIExtraction {
  /** Salida sin validar: nunca se confía en ella hasta pasar por la conciliación. */
  output: unknown;
  model: string;
  usage: TicketAIUsage;
}

export interface TicketAIProvider {
  readonly name: string;
  extract(input: TicketAIInput): Promise<TicketAIExtraction>;
}

export type TicketAIErrorCode =
  | "timeout"
  | "rate_limited"
  | "unavailable"
  | "refused"
  | "invalid_response"
  | "not_configured";

/** Los adaptadores traducen a esto los errores de cada proveedor. */
export class TicketAIError extends Error {
  constructor(
    readonly code: TicketAIErrorCode,
    message?: string
  ) {
    super(message ?? code);
    this.name = "TicketAIError";
  }
}
