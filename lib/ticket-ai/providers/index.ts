// Proveedores disponibles. Se recibe el entorno como parámetro para que el motor no
// lea process.env ni dependa de ningún proveedor concreto.
import { createTicketAIProvider, resolveTicketAIConfig, type TicketAIProviderFactory } from "../config";
import type { TicketAIProvider } from "../types";
import { createOpenAIProvider } from "./openai";

export function createTicketAIProviderFromEnv(env: Record<string, string | undefined>): TicketAIProvider | null {
  const config = resolveTicketAIConfig(env);
  if (!config) return null;

  const factories: Record<string, TicketAIProviderFactory> = {
    openai: ({ model }) => createOpenAIProvider({ apiKey: env.OPENAI_API_KEY ?? "", model }),
  };
  return createTicketAIProvider(config, factories);
}
