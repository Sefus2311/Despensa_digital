import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { budgetBlock, MAX_ATTEMPTS_PER_TICKET, reserveAttempt, settleAttempt, spentUsd, type BudgetLedger } from "../budget";
import { compareWithReference } from "../compare";
import { interpretTicket } from "../interpret";
import { TICKET_JSON_SCHEMA } from "../ticket-schema";
import { TicketAIError, type TicketAIErrorCode } from "../types";
import { createTicketAIProviderFromEnv } from "./index";
import { buildOpenAIRequest, createOpenAIProvider, OPENAI_MAX_OUTPUT_TOKENS } from "./openai";
import { estimateOpenAICostUsd, openAICallReserveUsd } from "./openai-pricing";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const KEY = "sk-clave-de-prueba";
const PDF = { name: "mi-ticket-personal.pdf", type: "application/pdf", bytes: new TextEncoder().encode("%PDF-1.7 prueba") };

// Una salida tal como la devuelve el modo estricto: todos los campos, con null.
function strictOutput(overrides: Json = {}): Json {
  return {
    schema: "receipt_interpretation_v1",
    schema_version: "1.1",
    receipt: {
      supermarket: "SUPER EJEMPLO",
      tax_id: null,
      store_address: null,
      store_postal_code: null,
      store_city: null,
      store_phone: null,
      purchase_date: "2026-10-01",
      purchase_time: null,
      receipt_number: null,
      currency: "EUR",
      subtotal: null,
      tax_total: null,
      total: 5,
      rounding_adjustment: null,
      payment_method: null,
      taxes: [],
    },
    lines: [
      {
        line_number: 1,
        raw_text: "1 ARROZ EJEMPLO 5,00",
        product_name: "Arroz de ejemplo",
        brand: null,
        commercial_name: null,
        category: "ALIMENTACIÓN",
        purchase_quantity: 1,
        units_per_pack: null,
        inventory_quantity: null,
        unit: "ud.",
        unit_price: null,
        price_basis: null,
        gross_price: null,
        line_discount: null,
        discount_text: null,
        total_price: 5,
        is_inventory_item: true,
        confidence: 0.9,
        review_required: false,
        notes: null,
      },
    ],
    general_discounts: [],
    returns: [],
    voided_lines: [],
    warnings: [],
    ...overrides,
  };
}

function apiBody(output: Json = strictOutput(), extra: Json = {}): Json {
  return {
    status: "completed",
    model: "gpt-6-luna",
    output: [
      { type: "reasoning", summary: [] },
      { type: "message", content: [{ type: "output_text", text: JSON.stringify(output) }] },
    ],
    usage: { input_tokens: 1000, output_tokens: 200 },
    ...extra,
  };
}

function providerWith(respond: () => Response | Promise<Response>) {
  const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => respond());
  return { fetchImpl, provider: createOpenAIProvider({ apiKey: KEY, model: "gpt-6-luna", fetchImpl }) };
}

const json = (body: Json, status = 200) => new Response(JSON.stringify(body), { status });

describe("petición a OpenAI", () => {
  it("usa la Responses API, con el PDF y salida estructurada estricta", async () => {
    const { fetchImpl, provider } = providerWith(() => json(apiBody()));
    await interpretTicket({ file: PDF, provider });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);

    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("gpt-6-luna");
    expect(body.store).toBe(false);
    expect(body.max_output_tokens).toBe(OPENAI_MAX_OUTPUT_TOKENS);
    expect(body.text.format).toMatchObject({ type: "json_schema", strict: true, name: "receipt_interpretation" });
    const file = body.input[0].content.find((c: Json) => c.type === "input_file");
    expect(file.file_data).toBe(`data:application/pdf;base64,${Buffer.from(PDF.bytes).toString("base64")}`);
  });

  it("no envía el nombre real del fichero", () => {
    const body = JSON.stringify(buildOpenAIRequest("gpt-6-luna", { pdf: PDF.bytes }));
    expect(body).toContain("ticket.pdf");
    expect(body).not.toContain("mi-ticket-personal");
  });

  it("el modelo es configurable", () => {
    expect(buildOpenAIRequest("otro-modelo", { pdf: PDF.bytes }).model).toBe("otro-modelo");
  });

  it("no reintenta por su cuenta", async () => {
    const { fetchImpl, provider } = providerWith(() => json({ error: { code: "server_error" } }, 500));
    await interpretTicket({ file: PDF, provider });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("esquema estricto", () => {
  const visit = (node: Json, onObject: (o: Json) => void) => {
    if (Array.isArray(node)) return node.forEach((n) => visit(n, onObject));
    if (typeof node !== "object" || node === null) return;
    if (node.type === "object") onObject(node);
    Object.values(node).forEach((n) => visit(n, onObject));
  };

  it("todo objeto tiene todos sus campos en required y sin adicionales", () => {
    let objects = 0;
    visit(TICKET_JSON_SCHEMA, (o) => {
      objects += 1;
      expect(o.additionalProperties).toBe(false);
      expect([...o.required].sort()).toEqual(Object.keys(o.properties).sort());
    });
    expect(objects).toBeGreaterThan(5);
  });

  it("no usa palabras clave no admitidas ni un anyOf en la raíz", () => {
    const text = JSON.stringify(TICKET_JSON_SCHEMA);
    for (const keyword of ["allOf", '"not"', "dependentRequired", '"if"', '"then"', '"else"', "anyOf"]) {
      expect(text).not.toContain(keyword);
    }
    expect((TICKET_JSON_SCHEMA as Json).type).toBe("object");
  });

  it("no ofrece un campo para la Casa", () => {
    expect(JSON.stringify(TICKET_JSON_SCHEMA)).not.toMatch(/home_id/);
  });

  it("una salida estricta llena de null supera el contrato", async () => {
    const { provider } = providerWith(() => json(apiBody()));
    const result = await interpretTicket({ file: PDF, provider });
    expect(result.outcome).toBe("ready_for_review");
    expect(result.reconciliation?.status).toBe("consistent");
    expect(result.run).toMatchObject({ provider: "openai", model: "gpt-6-luna", usage: { inputTokens: 1000, outputTokens: 200 } });
  });

  it("la validez no se fía de la IA: una salida con forma correcta pero mal sumada se rechaza", async () => {
    const wrong = strictOutput();
    wrong.receipt.total = 6;
    const { provider } = providerWith(() => json(apiBody(wrong)));
    const result = await interpretTicket({ file: PDF, provider });
    expect(result.outcome).toBe("invalid_output");
  });

  it("descuentos, anulaciones y peso pasan por el mismo contrato", async () => {
    const output = strictOutput({
      general_discounts: [{ raw_text: "CUPON", type: "coupon", amount: 1 }],
      voided_lines: [
        { raw_text: "X -1,00", original_raw_text: "X 1,00", quantity: 1, charged_amount: 1, voided_amount: 1, remaining_line_number: null },
      ],
    });
    output.receipt.total = 4;
    Object.assign(output.lines[0], {
      purchase_quantity: 0.5,
      unit: "kg",
      unit_price: 12,
      price_basis: "kg",
      gross_price: 6,
      line_discount: 1,
      total_price: 5,
    });
    const { provider } = providerWith(() => json(apiBody(output)));
    const result = await interpretTicket({ file: PDF, provider });
    expect(result.reconciliation?.status).toBe("consistent");
  });
});

describe("respuestas y errores de OpenAI", () => {
  const cases: [string, () => Response, TicketAIErrorCode][] = [
    ["clave no válida", () => json({ error: { code: "invalid_api_key" } }, 401), "not_configured"],
    ["modelo no disponible", () => json({ error: { code: "model_not_found" } }, 404), "not_configured"],
    ["esquema rechazado", () => json({ error: { code: "invalid_json_schema" } }, 400), "not_configured"],
    ["límite o saldo", () => json({ error: { code: "insufficient_quota" } }, 429), "rate_limited"],
    ["error del servicio", () => json({}, 500), "unavailable"],
    ["fallo de generación", () => json(apiBody(strictOutput(), { status: "failed", error: { code: "server_error" } })), "unavailable"],
    ["respuesta cortada", () => json(apiBody(strictOutput(), { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } })), "invalid_response"],
    ["JSON ilegible", () => json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "{no" }] }], usage: { input_tokens: 1, output_tokens: 1 } }), "invalid_response"],
    ["cuerpo ilegible", () => new Response("<html>"), "invalid_response"],
    ["sin consumo", () => json(apiBody(strictOutput(), { usage: undefined })), "invalid_response"],
    ["rechazo", () => json({ status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }], usage: { input_tokens: 1, output_tokens: 1 } }), "refused"],
  ];

  it.each(cases)("%s", async (_name, respond, code) => {
    const { provider } = providerWith(respond);
    const result = await interpretTicket({ file: PDF, provider });
    expect(result.outcome).toBe("provider_failed");
    expect(result.run.error_code).toBe(code);
  });

  it("ningún error contiene la clave ni lo enviado", async () => {
    const { provider } = providerWith(() => json({ error: { code: "x", message: `clave ${KEY} rechazada` } }, 401));
    const error = await provider
      .extract({ pdf: PDF.bytes, contractVersion: "1.1", signal: new AbortController().signal })
      .catch((e: TicketAIError) => e);
    expect((error as TicketAIError).message).toBe("OpenAI HTTP 401 (x)");
    expect(JSON.stringify(await interpretTicket({ file: PDF, provider }))).not.toContain(KEY);
  });

  it("agotar el tiempo aborta la petición", async () => {
    let signal: AbortSignal | null | undefined;
    const provider = createOpenAIProvider({
      apiKey: KEY,
      model: "gpt-6-luna",
      fetchImpl: (_url, init) => {
        signal = init.signal;
        return new Promise(() => {});
      },
    });
    const result = await interpretTicket({ file: PDF, provider, timeoutMs: 5 });
    expect(result.run.error_code).toBe("timeout");
    expect(signal?.aborted).toBe(true);
  });

  it("un fallo de red no expone su contenido", async () => {
    const provider = createOpenAIProvider({
      apiKey: KEY,
      model: "gpt-6-luna",
      fetchImpl: async () => {
        throw new TypeError(`fallo con ${KEY}`);
      },
    });
    const error = await provider
      .extract({ pdf: PDF.bytes, contractVersion: "1.1", signal: new AbortController().signal })
      .catch((e: TicketAIError) => e);
    expect((error as TicketAIError).message).not.toContain(KEY);
  });

  it("un archivo no válido no llega a OpenAI", async () => {
    const { fetchImpl, provider } = providerWith(() => json(apiBody()));
    await interpretTicket({ file: { ...PDF, bytes: new TextEncoder().encode("no") }, provider });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("configuración", () => {
  const env = { TICKET_AI_PROVIDER: "openai", TICKET_AI_MODEL: "gpt-6-luna", OPENAI_API_KEY: KEY };

  it("se selecciona por el entorno", () => {
    expect(createTicketAIProviderFromEnv(env)?.name).toBe("openai");
  });

  it("sin configurar queda desactivado", () => {
    expect(createTicketAIProviderFromEnv({})).toBeNull();
  });

  it("sin clave no se crea", () => {
    expect(() => createTicketAIProviderFromEnv({ ...env, OPENAI_API_KEY: " " })).toThrow(/OPENAI_API_KEY/);
  });

  it("no acepta otro proveedor ni configuración pública", () => {
    expect(() => createTicketAIProviderFromEnv({ ...env, TICKET_AI_PROVIDER: "otro" })).toThrow(/desconocido/);
    expect(() => createTicketAIProviderFromEnv({ ...env, NEXT_PUBLIC_TICKET_AI_MODEL: "x" })).toThrow(/pública/);
  });
});

describe("coste", () => {
  it("calcula con el precio publicado de gpt-6-luna", () => {
    expect(estimateOpenAICostUsd("gpt-6-luna", { inputTokens: 10_000, outputTokens: 1000 })).toBeCloseTo(0.0015, 8);
    expect(estimateOpenAICostUsd("gpt-6-luna", { inputTokens: 272_000, outputTokens: 0 })).toBeCloseTo(0.0272, 8);
  });

  it("por encima de 272.000 tokens aplica el doble en entrada y 1,5 en salida", () => {
    expect(estimateOpenAICostUsd("gpt-6-luna", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(0.95, 8);
  });

  it("un modelo sin precio no se puede presupuestar", () => {
    expect(() => openAICallReserveUsd("otro-modelo")).toThrow(/Sin precio/);
    expect(() => estimateOpenAICostUsd("constructor", { inputTokens: 1, outputTokens: 1 })).toThrow(/Sin precio/);
  });

  it("la reserva cubre el peor caso de contexto corto", () => {
    expect(openAICallReserveUsd("gpt-6-luna")).toBeCloseTo(0.0432, 6);
  });
});

describe("presupuesto preventivo", () => {
  const empty = (budget = 3): BudgetLedger => ({ budget_usd: budget, attempts: [] });
  const NOW = new Date("2026-11-01T00:00:00Z");

  it("permite la llamada si cabe", () => {
    expect(budgetBlock(empty(), "t1", 0.04)).toBeNull();
  });

  it("bloquea si lo gastado más lo previsto supera el presupuesto", () => {
    const ledger = empty();
    settleAttempt(reserveAttempt(ledger, "t1", 2.98, NOW), 2.98);
    expect(budgetBlock(ledger, "t2", 0.04)).toMatch(/presupuesto/);
    expect(budgetBlock(ledger, "t2", 0.02)).toBeNull();
  });

  it("como máximo dos interpretaciones por ticket", () => {
    const ledger = empty();
    for (let i = 0; i < MAX_ATTEMPTS_PER_TICKET; i++) settleAttempt(reserveAttempt(ledger, "t1", 0.01, NOW), 0.01);
    expect(budgetBlock(ledger, "t1", 0.01)).toMatch(/máximo/);
    expect(budgetBlock(ledger, "t2", 0.01)).toBeNull();
  });

  it("una llamada fallida o interrumpida sigue contando por lo reservado", () => {
    const ledger = empty();
    const attempt = reserveAttempt(ledger, "t1", 0.04, NOW);
    expect(spentUsd(ledger)).toBe(0.04);
    expect(attempt.settled).toBe(false);
    settleAttempt(attempt, 0.002);
    expect(spentUsd(ledger)).toBe(0.002);
  });
});

describe("comparación con la referencia", () => {
  it("una interpretación idéntica no tiene diferencias", () => {
    const result = compareWithReference(strictOutput(), strictOutput());
    expect(result).toMatchObject({
      supermarket_ok: true,
      date_ok: true,
      total_ok: true,
      lines_expected: 1,
      lines_found: 1,
      lines_correct: 1,
      differences: [],
      voided_lines_ok: true,
    });
  });

  it("un total correcto no oculta los errores de línea", () => {
    const actual = strictOutput();
    actual.lines[0].purchase_quantity = 2;
    actual.lines[0].unit = "kg";
    actual.lines[0].unit_price = 3;
    const result = compareWithReference(actual, strictOutput());
    expect(result.total_ok).toBe(true);
    expect(result.lines_correct).toBe(0);
    expect(result).toMatchObject({ quantity_errors: 1, unit_errors: 1, price_errors: 1 });
  });

  it("empareja por importe si cambia el texto, y lo anota", () => {
    const actual = strictOutput();
    actual.lines[0].raw_text = "ARROZ EJEMPLO";
    const result = compareWithReference(actual, strictOutput());
    expect(result.lines_correct).toBe(1);
    expect(result.raw_text_differences).toBe(1);
  });

  it("detecta líneas ausentes y sobrantes", () => {
    const actual = strictOutput();
    actual.lines[0].raw_text = "OTRA COSA";
    actual.lines[0].total_price = 9;
    const result = compareWithReference(actual, strictOutput());
    expect(result.lines_missing).toEqual(["1 ARROZ EJEMPLO 5,00"]);
    expect(result.lines_extra).toEqual(["OTRA COSA"]);
  });

  it("el nombre interpretado se informa, pero no cuenta como error de línea", () => {
    const actual = strictOutput();
    actual.lines[0].product_name = "Arroz";
    const result = compareWithReference(actual, strictOutput());
    expect(result.lines_correct).toBe(1);
    expect(result.interpretive_differences[0]).toMatchObject({ field: "product_name" });
  });

  it("detecta supermercado, fecha, total, anulaciones y descuentos distintos", () => {
    const actual = strictOutput({
      voided_lines: [{ voided_amount: 1 }],
      general_discounts: [{ amount: 1 }],
    });
    actual.receipt.supermarket = "OTRO";
    actual.receipt.purchase_date = "2026-10-02";
    actual.receipt.total = 6;
    expect(compareWithReference(actual, strictOutput())).toMatchObject({
      supermarket_ok: false,
      date_ok: false,
      total_ok: false,
      voided_lines_ok: false,
      general_discounts_ok: false,
    });
  });
});

describe("aislamiento del proveedor", () => {
  const walk = (folder: string): { file: string; source: string }[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) return walk(full);
      return /\.tsx?$/.test(entry.name) ? [{ file: full, source: readFileSync(full, "utf-8") }] : [];
    });
  const root = path.resolve(__dirname, "../../..");

  it("OpenAI solo aparece en su adaptador", () => {
    const business = [
      ...walk(path.join(root, "app")),
      ...walk(path.join(root, "components")),
      ...walk(path.join(root, "lib/receipt-import")).filter((f) => !f.file.endsWith(".test.ts")),
      ...walk(path.join(root, "lib/interpreter")),
      ...walk(path.join(root, "lib/ticket-ai")).filter((f) => !f.file.includes("providers") && !f.file.endsWith(".test.ts")),
    ];
    expect(business.length).toBeGreaterThan(10);
    for (const { file, source } of business) {
      expect(source, file).not.toMatch(/openai|OPENAI_API_KEY/i);
    }
  });

  it("el adaptador no conoce Supabase, ni la Casa, ni el importador", () => {
    for (const { file, source } of walk(path.join(root, "lib/ticket-ai/providers")).filter((f) => !f.file.endsWith(".test.ts"))) {
      const imports = source.match(/^import .*$/gm)?.join("\n") ?? "";
      expect(imports, file).not.toMatch(/supabase|persist|adapter|home/);
    }
  });

  it("no hay secretos públicos ni una clave en el código", () => {
    for (const { file, source } of walk(path.join(root, "lib/ticket-ai"))) {
      expect(source, file).not.toMatch(/process\.env\.NEXT_PUBLIC/);
      expect(source, file).not.toMatch(/sk-(?!clave-de-prueba|secreto)[A-Za-z0-9_-]{8,}/);
    }
  });
});
