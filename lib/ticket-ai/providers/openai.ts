// Adaptador de OpenAI: Responses API con entrada PDF y Structured Outputs. Sin SDK.
// Todo lo específico de OpenAI vive aquí: el motor solo ve TicketAIProvider. Solo
// servidor: necesita OPENAI_API_KEY, que nunca debe llegar al navegador.
import { TICKET_INSTRUCTIONS, TICKET_JSON_SCHEMA, TICKET_SCHEMA_NAME } from "../ticket-schema";
import { TicketAIError, type TicketAIExtraction, type TicketAIInput, type TicketAIProvider } from "../types";

const RESPONSES_URL = "https://api.openai.com/v1/responses";

/** Tope de salida: también acota el coste máximo de cada llamada. */
export const OPENAI_MAX_OUTPUT_TOKENS = 16_000;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface OpenAIContent {
  type?: string;
  text?: string;
}

interface OpenAIResponseBody {
  status?: string;
  model?: string;
  error?: { code?: string } | null;
  incomplete_details?: { reason?: string } | null;
  output?: { type?: string; content?: OpenAIContent[] }[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

function errorFromStatus(status: number, apiCode: string | undefined): TicketAIError {
  // Solo estado y código de la API: el mensaje completo podría incluir datos enviados.
  const detail = `OpenAI HTTP ${status}${apiCode ? ` (${apiCode})` : ""}`;
  if (status === 429) return new TicketAIError("rate_limited", detail);
  if ([400, 401, 403, 404, 413, 422].includes(status)) return new TicketAIError("not_configured", detail);
  return new TicketAIError("unavailable", detail);
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function buildOpenAIRequest(model: string, input: Pick<TicketAIInput, "pdf">) {
  return {
    model,
    // Sin esto, la API guarda la respuesta por defecto.
    store: false,
    max_output_tokens: OPENAI_MAX_OUTPUT_TOKENS,
    instructions: TICKET_INSTRUCTIONS,
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_file",
            // Nombre fijo: el del fichero real no aporta nada y podría ser personal.
            filename: "ticket.pdf",
            file_data: `data:application/pdf;base64,${toBase64(input.pdf)}`,
            // Letra pequeña y posibles escaneados: hay que leer bien la imagen.
            detail: "high",
          },
          { type: "input_text", text: "Interpreta este ticket de compra." },
        ],
      },
    ],
    text: {
      format: { type: "json_schema", name: TICKET_SCHEMA_NAME, schema: TICKET_JSON_SCHEMA, strict: true },
    },
  };
}

function parseResponse(body: OpenAIResponseBody, requestedModel: string): TicketAIExtraction {
  if (body.status === "failed" || body.error) {
    throw new TicketAIError("unavailable", `OpenAI status failed (${body.error?.code ?? "sin código"})`);
  }
  if (body.status !== "completed") {
    throw new TicketAIError(
      "invalid_response",
      `OpenAI status ${body.status ?? "desconocido"} (${body.incomplete_details?.reason ?? "sin motivo"})`
    );
  }

  const contents = (body.output ?? []).filter((item) => item.type === "message").flatMap((item) => item.content ?? []);
  if (contents.some((content) => content.type === "refusal")) {
    throw new TicketAIError("refused", "OpenAI ha rechazado interpretar el ticket");
  }

  const text = contents
    .filter((content) => content.type === "output_text")
    .map((content) => content.text ?? "")
    .join("");

  let output: unknown;
  try {
    output = JSON.parse(text);
  } catch {
    throw new TicketAIError("invalid_response", "OpenAI no ha devuelto un JSON legible");
  }

  const inputTokens = body.usage?.input_tokens;
  const outputTokens = body.usage?.output_tokens;
  if (typeof inputTokens !== "number" || typeof outputTokens !== "number") {
    throw new TicketAIError("invalid_response", "OpenAI no ha informado del consumo");
  }

  return {
    output,
    model: body.model ?? requestedModel,
    usage: { inputTokens, outputTokens },
  };
}

export function createOpenAIProvider({
  apiKey,
  model,
  fetchImpl = (url, init) => fetch(url, init),
}: {
  apiKey: string;
  model: string;
  fetchImpl?: FetchLike;
}): TicketAIProvider {
  if (!apiKey.trim()) throw new TicketAIError("not_configured", "Falta OPENAI_API_KEY");

  return {
    name: "openai",
    // Sin reintentos: repetir una llamada cuesta dinero y lo decide quien llama.
    async extract(input): Promise<TicketAIExtraction> {
      let response: Response;
      try {
        response = await fetchImpl(RESPONSES_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(buildOpenAIRequest(model, input)),
          signal: input.signal,
        });
      } catch (error) {
        if (input.signal.aborted) throw new TicketAIError("timeout");
        throw new TicketAIError("unavailable", `OpenAI sin respuesta (${(error as Error).name})`);
      }

      if (!response.ok) {
        const errorBody = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
        throw errorFromStatus(response.status, errorBody?.error?.code);
      }

      let body: OpenAIResponseBody;
      try {
        body = (await response.json()) as OpenAIResponseBody;
      } catch {
        throw new TicketAIError("invalid_response", "OpenAI ha devuelto una respuesta ilegible");
      }
      return parseResponse(body, model);
    },
  };
}
