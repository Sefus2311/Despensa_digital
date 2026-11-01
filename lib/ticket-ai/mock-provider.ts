import type { TicketAIExtraction, TicketAIInput, TicketAIProvider } from "./types";

type MockBehaviour = (input: TicketAIInput) => unknown | Promise<unknown>;

/**
 * Proveedor simulado, sin red ni coste: devuelve la salida indicada o lanza lo que
 * lance `behaviour`. Sirve para probar el motor sin depender de ningún servicio.
 */
export function createMockTicketProvider(
  behaviour: MockBehaviour,
  { name = "mock", model = "mock-1" }: { name?: string; model?: string } = {}
): TicketAIProvider & { calls: number } {
  return {
    name,
    calls: 0,
    async extract(input): Promise<TicketAIExtraction> {
      this.calls += 1;
      const output = await behaviour(input);
      return { output, model, usage: { inputTokens: 100, outputTokens: 50 } };
    },
  };
}
