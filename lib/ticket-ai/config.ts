import type { TicketAIProvider } from "./types";

export interface TicketAIConfig {
  provider: string;
  model: string;
}

export type TicketAIProviderFactory = (config: TicketAIConfig) => TicketAIProvider;

/**
 * Proveedor y modelo salen del entorno del servidor. Sin configurar, el motor
 * queda desactivado (null). Una variable NEXT_PUBLIC_ llegaría al navegador, así
 * que se rechaza en vez de ignorarse.
 */
export function resolveTicketAIConfig(env: Record<string, string | undefined>): TicketAIConfig | null {
  const exposed = Object.keys(env).filter((key) => key.startsWith("NEXT_PUBLIC_TICKET_AI"));
  if (exposed.length > 0) {
    throw new Error(`La configuración de IA no puede ser pública: ${exposed.join(", ")}`);
  }

  const provider = env.TICKET_AI_PROVIDER?.trim();
  const model = env.TICKET_AI_MODEL?.trim();
  if (!provider && !model) return null;
  if (!provider || !model) {
    throw new Error("Hay que indicar TICKET_AI_PROVIDER y TICKET_AI_MODEL a la vez.");
  }
  return { provider, model };
}

/** Único punto donde se elige proveedor: añadir uno no cambia nada más. */
export function createTicketAIProvider(
  config: TicketAIConfig,
  factories: Record<string, TicketAIProviderFactory>
): TicketAIProvider {
  const factory = Object.hasOwn(factories, config.provider) ? factories[config.provider] : undefined;
  if (!factory) throw new Error(`Proveedor de IA desconocido: ${config.provider}`);
  return factory(config);
}
