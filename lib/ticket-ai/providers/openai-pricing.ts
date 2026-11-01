import { OPENAI_MAX_OUTPUT_TOKENS } from "./openai";

// Precios en USD por millón de tokens, nivel Standard. Fuente:
// developers.openai.com/api/docs/pricing, consultada el 2026-11-01. Un modelo sin
// precio no se puede presupuestar, así que se rechaza en vez de suponer uno.
const PRICES: Record<string, { input: number; output: number }> = {
  "gpt-6-luna": { input: 0.1, output: 0.5 },
};

// Por encima de esto, OpenAI cobra el doble la entrada y 1,5 veces la salida.
const LONG_CONTEXT_TOKENS = 272_000;

function priceOf(model: string) {
  if (!Object.hasOwn(PRICES, model)) throw new Error(`Sin precio conocido para el modelo ${model}.`);
  return PRICES[model];
}

/** Coste estimado. Cuenta toda la entrada a precio normal, sin descuento de caché: peor caso. */
export function estimateOpenAICostUsd(model: string, usage: { inputTokens: number; outputTokens: number }): number {
  const price = priceOf(model);
  const long = usage.inputTokens > LONG_CONTEXT_TOKENS;
  return (
    (usage.inputTokens * price.input * (long ? 2 : 1) + usage.outputTokens * price.output * (long ? 1.5 : 1)) /
    1_000_000
  );
}

/** Reserva antes de llamar: toda la entrada de contexto corto y el tope de salida. */
export function openAICallReserveUsd(model: string): number {
  return estimateOpenAICostUsd(model, { inputTokens: LONG_CONTEXT_TOKENS, outputTokens: OPENAI_MAX_OUTPUT_TOKENS });
}
