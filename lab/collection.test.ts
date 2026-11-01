import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budgetBlock, type BudgetLedger } from "@/lib/ticket-ai/budget";
import { compareNormalized, measureOf } from "@/lib/ticket-ai/compare-normalized";
import { createMockTicketProvider } from "@/lib/ticket-ai/mock-provider";
import { OPENAI_MAX_OUTPUT_TOKENS } from "@/lib/ticket-ai/providers/openai";
import { openAICallReserveUsd } from "@/lib/ticket-ai/providers/openai-pricing";
import { TicketAIError } from "@/lib/ticket-ai/types";
import {
  buildGlobalReport,
  duplicateIds,
  pdfKind,
  promptVersion,
  readAuthorizedIds,
  runCollectionTicket,
  scanCollection,
  selectTickets,
  summarizeEntry,
  writeLabFile,
} from "./collection";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function referenceJson(overrides: Json = {}): Json {
  return {
    schema: "receipt_interpretation_v1",
    schema_version: "1.0",
    status: "PENDIENTE_REVISION",
    receipt: { supermarket: "SUPER EJEMPLO", purchase_date: "2026-10-01", purchase_time: "10:00", receipt_number: "A1", total: 5 },
    lines: [
      {
        line_number: 1,
        raw_text: "ARROZ EJEMPLO 5,00",
        product_name: "Arroz",
        category: "ALIMENTACIÓN",
        purchase_quantity: 1,
        unit: "ud.",
        total_price: 5,
      },
    ],
    discounts: [],
    warnings: [],
    ...overrides,
  };
}

let root: string;

function addTicket(folder: string, pdfBody = folder, json: Json = referenceJson(), jsonName = "ref.json") {
  const dir = path.join(root, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "ticket.pdf"), `%PDF-1.7 ${pdfBody}`);
  if (json) writeFileSync(path.join(dir, jsonName), JSON.stringify(json));
  return dir;
}

function snapshot(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir)
      .filter((name) => !name.startsWith("MD_LAB_"))
      .map((name) => [name, createHash("sha256").update(readFileSync(path.join(dir, name))).digest("hex")])
  );
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "md-lab-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("enumeración de la colección", () => {
  it("identifica por el hash del PDF, independiente del nombre de la carpeta", () => {
    addTicket("carpeta A", "uno");
    const [entry] = scanCollection(root);
    const expected = createHash("sha256").update("%PDF-1.7 uno").digest("hex");
    expect(entry).toMatchObject({ id: expected.slice(0, 12), sha256: expected, pdfName: "ticket.pdf", referenceName: "ref.json", problems: [] });
  });

  it("señala lo que falta sin suponer nada", () => {
    addTicket("sin json", "a", null);
    const [entry] = scanCollection(root);
    expect(entry.referenceName).toBeNull();
    expect(entry.problems[0]).toMatch(/JSON de referencia/);
  });

  it("con dos referencias válidas no elige ninguna", () => {
    const dir = addTicket("doble");
    writeFileSync(path.join(dir, "otra.json"), JSON.stringify(referenceJson()));
    expect(scanCollection(root)[0].referenceName).toBeNull();
  });

  it("un JSON de otro formato no se toma como referencia", () => {
    const dir = addTicket("con extra");
    writeFileSync(path.join(dir, "notas.json"), JSON.stringify({ supermercado: "X" }));
    expect(scanCollection(root)[0]).toMatchObject({ referenceName: "ref.json", problems: [] });
  });

  it("ignora los archivos del laboratorio", () => {
    const dir = addTicket("con resultados");
    writeFileSync(path.join(dir, "MD_LAB_RESULTADO_1.json"), JSON.stringify(referenceJson()));
    expect(scanCollection(root)[0]).toMatchObject({ referenceName: "ref.json", problems: [] });
  });

  it("detecta un PDF sin firma y uno repetido", () => {
    const dir = addTicket("mala");
    writeFileSync(path.join(dir, "ticket.pdf"), "no soy un pdf");
    addTicket("uno", "igual");
    addTicket("dos", "igual");
    const entries = scanCollection(root);
    expect(entries.find((e) => e.folder === "mala")?.problems.join()).toMatch(/firma/);
    expect(duplicateIds(entries)).toHaveLength(1);
  });

  it("selecciona uno, varios, todos o ninguno", () => {
    addTicket("a", "a");
    addTicket("b", "b");
    addTicket("c", "c");
    const entries = scanCollection(root);
    expect(selectTickets(entries, undefined)).toEqual([]);
    expect(selectTickets(entries, " ")).toEqual([]);
    expect(selectTickets(entries, "all")).toHaveLength(3);
    expect(selectTickets(entries, "a").map((e) => e.folder)).toEqual(["a"]);
    expect(selectTickets(entries, `b, ${entries[2].id}`).map((e) => e.folder)).toEqual(["b", "c"]);
    expect(() => selectTickets(entries, "nada")).toThrow(/desconocido/);
  });

  it("una advertencia que niega un descuento no clasifica el ticket como tal", () => {
    addTicket("puntos", "p", referenceJson({ warnings: ["la línea punts físics 0,00 no se trata como producto ni como descuento"] }));
    addTicket("dto", "d", referenceJson({ warnings: ["el descuento de 1,90 € se ha integrado en el precio neto"] }));
    const [dto, puntos] = scanCollection(root).map((e) => summarizeEntry(e, "2026-11-01"));
    expect(puntos.has_discount).toBe(false);
    expect(dto).toMatchObject({ has_discount: true, group: "C" });
  });

  it("el tipo de PDF se deduce de su estructura", () => {
    const text = Buffer.from("%PDF /Type /Font stream\nBT (hola) Tj ET\nendstream");
    const scan = Buffer.from("%PDF /Subtype /Image stream\nxxxx\nendstream");
    expect(pdfKind(text)).toBe("texto");
    expect(pdfKind(scan)).toBe("escaneado");
  });
});

describe("protección de los originales", () => {
  it("solo escribe archivos MD_LAB_ y nunca fuera de la carpeta", () => {
    const dir = addTicket("a");
    for (const name of ["ref.json", "ticket.pdf", "otro.json", "../MD_LAB_X.json", "sub/MD_LAB_X.json"]) {
      expect(() => writeLabFile(dir, name, "x")).toThrow(/no permitido/);
    }
    expect(JSON.parse(readFileSync(path.join(dir, "ref.json"), "utf-8")).schema).toBe("receipt_interpretation_v1");
  });

  it("nunca sobrescribe: si el nombre existe, crea otra versión", () => {
    const dir = addTicket("a");
    const first = writeLabFile(dir, "MD_LAB_INCIDENCIAS.md", "primero");
    const second = writeLabFile(dir, "MD_LAB_INCIDENCIAS.md", "segundo");
    expect(path.basename(second)).toBe("MD_LAB_INCIDENCIAS_v2.md");
    expect(readFileSync(first, "utf-8")).toBe("primero");
    expect(readFileSync(second, "utf-8")).toBe("segundo");
  });

  it("generar el informe no toca los originales", () => {
    const dir = addTicket("a");
    const before = snapshot(dir);
    const summaries = scanCollection(root).map((e) => summarizeEntry(e, "2026-11-01"));
    const report = buildGlobalReport(summaries, "v", new Date());
    writeLabFile(root, "MD_LAB_INFORME.md", report);
    expect(snapshot(dir)).toEqual(before);
    expect(report).toMatch(/Carpetas encontradas: 1/);
  });
});

describe("ejecución sobre la colección", () => {
  const NOW = () => new Date("2026-11-02T10:00:00Z");

  function setup(output: unknown = referenceJson()) {
    const dir = addTicket("t1");
    const entry = scanCollection(root)[0];
    const ledger: BudgetLedger = { budget_usd: 3, attempts: [] };
    const saveLedger = vi.fn();
    const provider = createMockTicketProvider(() => output);
    const options = {
      entry,
      provider,
      model: "gpt-6-luna",
      version: "v1",
      ledger,
      saveLedger,
      authorizedIds: [entry.id],
      reserveUsd: 0.04,
      estimateCost: () => 0.002,
      now: NOW,
    };
    return { dir, entry, ledger, saveLedger, provider, options };
  }

  it("sin autorización expresa no se llama al proveedor", async () => {
    const { provider, options, ledger } = setup();
    const result = await runCollectionTicket({ ...options, authorizedIds: [] });
    expect(result).toMatchObject({ status: "blocked" });
    expect(result.reason).toMatch(/autorización/);
    expect(provider.calls).toBe(0);
    expect(ledger.attempts).toHaveLength(0);
  });

  it("sin archivo de autorización no hay ningún ticket autorizado", () => {
    expect(readAuthorizedIds(path.join(root, "no-existe.json"))).toEqual([]);
  });

  it("guarda resultado y comparación como archivos nuevos, con sus metadatos", async () => {
    const { dir, options } = setup();
    const before = snapshot(dir);
    const result = await runCollectionTicket(options);
    expect(result).toMatchObject({ status: "done", outcome: "ready_for_review", headerOk: true, linesCorrect: 1, linesExpected: 1 });

    const names = readdirSync(dir).filter((name) => name.startsWith("MD_LAB_"));
    expect(names).toHaveLength(2);
    const stored = JSON.parse(readFileSync(path.join(dir, names.find((n) => n.includes("RESULTADO"))!), "utf-8"));
    expect(stored).toMatchObject({
      provider: "mock",
      model: "mock-1",
      prompt_version: "v1",
      contract_version: "1.1",
      usage: { inputTokens: 100, outputTokens: 50 },
      estimated_cost_usd: 0.002,
      outcome: "ready_for_review",
    });
    expect(stored.latency_ms).toBeGreaterThanOrEqual(0);
    expect(stored.generated).toBeTruthy();
    expect(snapshot(dir)).toEqual(before);
  });

  it("repetir en el mismo segundo no sobrescribe el resultado anterior", async () => {
    const { dir, options } = setup();
    await runCollectionTicket(options);
    await runCollectionTicket(options);
    expect(readdirSync(dir).filter((name) => name.includes("RESULTADO"))).toHaveLength(2);
  });

  it("el gasto se reserva antes de llamar y se ajusta después", async () => {
    const { options, ledger, saveLedger } = setup();
    await runCollectionTicket(options);
    expect(saveLedger).toHaveBeenCalledTimes(2);
    expect(ledger.attempts[0]).toMatchObject({ cost_usd: 0.002, settled: true, model: "gpt-6-luna", prompt_version: "v1" });
  });

  it("como máximo dos intentos por ticket, modelo y versión", async () => {
    const { options, provider } = setup();
    await runCollectionTicket(options);
    await runCollectionTicket(options);
    expect((await runCollectionTicket(options)).reason).toMatch(/máximo/);
    expect(provider.calls).toBe(2);
    expect((await runCollectionTicket({ ...options, version: "v2" })).status).toBe("done");
    expect((await runCollectionTicket({ ...options, model: "otro" })).status).toBe("done");
  });

  it("respeta el presupuesto acumulado, incluido lo ya gastado", async () => {
    const { options, ledger, provider } = setup();
    ledger.attempts.push({ ticket: "otro", cost_usd: 2.99, settled: true, started_at: "x" });
    expect((await runCollectionTicket(options)).reason).toMatch(/presupuesto/);
    expect(provider.calls).toBe(0);
  });

  it("un fallo del proveedor cuenta lo reservado y queda registrado", async () => {
    const { dir, options, ledger } = setup();
    const provider = createMockTicketProvider(() => {
      throw new TicketAIError("rate_limited", "OpenAI HTTP 429 (credit_balance_exhausted)");
    });
    const result = await runCollectionTicket({ ...options, provider });
    expect(result).toMatchObject({ status: "done", outcome: "provider_failed", costUsd: 0.04 });
    expect(result.technicalError).toMatch(/credit_balance/);
    expect(ledger.attempts[0].settled).toBe(false);
    expect(readdirSync(dir).filter((name) => name.includes("COMPARACION"))).toHaveLength(0);
  });

  it("una carpeta con problemas no se envía", async () => {
    addTicket("sin ref", "b", null);
    const entry = scanCollection(root).find((e) => e.folder === "sin ref")!;
    const provider = createMockTicketProvider(() => referenceJson());
    const result = await runCollectionTicket({
      entry,
      provider,
      model: "m",
      version: "v",
      ledger: { budget_usd: 3, attempts: [] },
      saveLedger: () => {},
      authorizedIds: [entry.id],
      reserveUsd: 0.01,
      estimateCost: () => 0,
    });
    expect(result.status).toBe("blocked");
    expect(provider.calls).toBe(0);
  });
});

describe("presupuesto heredado", () => {
  it("conserva los apuntes antiguos, que siguen contando en el gasto", () => {
    const ledger: BudgetLedger = {
      budget_usd: 3,
      attempts: [{ ticket: "ticket-01", cost_usd: 2.97, settled: true, started_at: "x" }],
    };
    expect(budgetBlock(ledger, "nuevo", 0.04, { model: "m", prompt_version: "v" })).toMatch(/presupuesto/);
    expect(budgetBlock(ledger, "ticket-01", 0.01)).toBeNull();
  });
});

describe("comparación normalizada", () => {
  const line = (fields: Json) => ({
    line_number: 1,
    raw_text: "X",
    product_name: "X",
    category: "VARIOS",
    purchase_quantity: 1,
    unit: "ud.",
    total_price: 5,
    ...fields,
  });
  const ticket = (lines: Json[], extra: Json = {}) => referenceJson({ lines, ...extra });

  it("una interpretación idéntica no tiene diferencias", () => {
    const result = compareNormalized(referenceJson(), referenceJson());
    expect(result.header).toEqual({ supermarket_ok: true, date_ok: true, total_ok: true, receipt_number_ok: true, time_ok: true });
    expect(result.lines).toMatchObject({ expected: 1, matched: 1, correct: 1, missing: [], extra: [] });
    expect(result.economic.errors).toEqual([]);
    expect(result.text.exact).toBe(1);
  });

  describe("cantidades", () => {
    it("las dos formas de la referencia equivalen a kg de la IA", () => {
      const gr = { value: 194, unit: "gr." };
      expect(measureOf(line({ purchase_quantity: 0.194, unit: "kg" }))).toEqual(gr);
      expect(measureOf(line({ purchase_quantity: 0.194, unit: "gr.", inventory_quantity: 194 }))).toEqual(gr);
      expect(measureOf(line({ purchase_quantity: 1, unit: "gr.", inventory_quantity: 194 }))).toEqual(gr);
      expect(measureOf(line({ purchase_quantity: 0.194, unit: "gr." }))).toEqual(gr);
      expect(measureOf(line({ purchase_quantity: 350, unit: "gr." }))).toEqual({ value: 350, unit: "gr." });
      expect(measureOf(line({ purchase_quantity: 1.5, unit: "l" }))).toEqual({ value: 1500, unit: "ml." });
    });

    it("0,746 kg de la IA coincide con 1 gr. e inventario 746 de la referencia", () => {
      const reference = ticket([line({ raw_text: "PLATAN 0,746 kg", purchase_quantity: 1, unit: "gr.", inventory_quantity: 746 })]);
      const actual = ticket([line({ raw_text: "PLATAN 0,746 kg", purchase_quantity: 0.746, unit: "kg" })]);
      const result = compareNormalized(actual, reference);
      expect(result.quantity.errors).toEqual([]);
      expect(result.lines.correct).toBe(1);
    });

    it("un peso realmente distinto sí es un error", () => {
      const reference = ticket([line({ purchase_quantity: 0.194, unit: "gr.", inventory_quantity: 194 })]);
      const actual = ticket([line({ purchase_quantity: 0.2, unit: "kg" })]);
      const result = compareNormalized(actual, reference);
      expect(result.quantity.errors).toHaveLength(1);
      expect(result.lines.correct).toBe(0);
    });

    it("inventar 1 kg en un producto a granel sin peso se detecta", () => {
      const reference = ticket([line({ purchase_quantity: 1, unit: "ud." })]);
      const actual = ticket([line({ purchase_quantity: 2, unit: "kg" })]);
      expect(compareNormalized(actual, reference).quantity.errors).toHaveLength(1);
    });

    it("1 ud. frente a un envase de 2000 gr. es convención, no error", () => {
      const reference = ticket([line({ raw_text: "PATATA 2KG", purchase_quantity: 1, unit: "gr.", inventory_quantity: 2000 })]);
      const actual = ticket([line({ raw_text: "PATATA 2KG", purchase_quantity: 1, unit: "ud." })]);
      const result = compareNormalized(actual, reference);
      expect(result.quantity.errors).toEqual([]);
      expect(result.quantity.convention_differences).toHaveLength(1);
      expect(result.lines.correct).toBe(1);
    });
  });

  describe("economía e incompatibilidades", () => {
    it("un descuento integrado en la referencia no cuenta como error económico", () => {
      const reference = ticket([line({ total_price: 3.99, notes: "descuento de 0,83 € integrado en el precio neto" })]);
      const actual = ticket([line({ total_price: 4.82 })]);
      const result = compareNormalized(actual, reference);
      expect(result.economic.errors).toEqual([]);
      expect(result.contract.incompatibilities).toHaveLength(1);
      expect(result.lines.correct).toBe(1);
    });

    it("un importe distinto sin esa explicación sí es un error", () => {
      const result = compareNormalized(ticket([line({ total_price: 6 })]), ticket([line({ total_price: 5 })]));
      expect(result.economic.errors).toHaveLength(1);
      expect(result.lines.correct).toBe(0);
    });

    it("concilia con el total usando descuentos generales y devoluciones de la IA", () => {
      const reference = ticket([line({ total_price: 3.5, notes: "precio neto" })], { receipt: { total: 3.5 } });
      const actual = ticket([line({ total_price: 5 })], {
        receipt: { total: 3.5 },
        general_discounts: [{ raw_text: "CUPON", type: "coupon", amount: 1 }],
        returns: [{ raw_text: "DEV", quantity: 1, unit: "ud.", amount: 0.5 }],
      });
      const result = compareNormalized(actual, reference);
      expect(result.economic.reconciles_to_reference_total).toBe(true);
      expect(result.contract.incompatibilities.length).toBeGreaterThanOrEqual(2);
    });

    it("un total correcto no oculta errores de línea", () => {
      const reference = ticket([line({ raw_text: "A", total_price: 2 }), line({ raw_text: "B", line_number: 2, total_price: 3 })]);
      const actual = ticket([line({ raw_text: "A", total_price: 3 }), line({ raw_text: "B", line_number: 2, total_price: 2 })]);
      const result = compareNormalized(actual, reference);
      expect(result.header.total_ok).toBe(true);
      expect(result.lines.correct).toBe(0);
    });

    it("una línea sobrante a 0,00 € no es un error, y una con importe sí", () => {
      const extra = (total: number) => line({ raw_text: "PUNTS FISICS", line_number: 2, total_price: total });
      const zero = compareNormalized(ticket([line({}), extra(0)]), ticket([line({})]));
      expect(zero.lines.ignored_zero_extra).toEqual(["PUNTS FISICS"]);
      expect(zero.lines.extra).toEqual([]);
      expect(compareNormalized(ticket([line({}), extra(2)]), ticket([line({})])).lines.extra).toEqual(["PUNTS FISICS"]);
    });

    it("una línea que falta se informa", () => {
      const reference = ticket([line({ raw_text: "A" }), line({ raw_text: "B ZZZ", line_number: 2, total_price: 9 })]);
      expect(compareNormalized(ticket([line({ raw_text: "A" })]), reference).lines.missing).toEqual(["B ZZZ"]);
    });
  });

  describe("cabecera", () => {
    it("cada campo se mide por separado", () => {
      const actual = referenceJson({ receipt: { supermarket: "Super Ejemplo", purchase_date: "2026-10-02", purchase_time: "10:00", receipt_number: "A1", total: 6 } });
      expect(compareNormalized(actual, referenceJson()).header).toEqual({
        supermarket_ok: true,
        date_ok: false,
        total_ok: false,
        receipt_number_ok: true,
        time_ok: true,
      });
    });
  });

  it("una fecha ausente en el documento se distingue de una mal leída", () => {
    const receipt = referenceJson().receipt;
    const missing = compareNormalized(referenceJson({ receipt: { ...receipt, purchase_date: null } }), referenceJson());
    expect(missing.header.date_ok).toBe(false);
    expect(missing.date_missing_in_document).toBe(true);
    const wrong = compareNormalized(referenceJson({ receipt: { ...receipt, purchase_date: "2026-10-02" } }), referenceJson());
    expect(wrong.header.date_ok).toBe(false);
    expect(wrong.date_missing_in_document).toBe(false);
  });

  it("la versión 2 de envases coincide con la convención de la referencia", () => {
    const reference = ticket([line({ raw_text: "LLIMONA MALLA 1 KG", purchase_quantity: 1, unit: "gr.", inventory_quantity: 1000 })]);
    const actual = ticket([line({ raw_text: "LLIMONA MALLA 1 KG", purchase_quantity: 1, unit: "gr.", inventory_quantity: 1000, product_text: "LLIMONA MALLA 1 KG" })]);
    const result = compareNormalized(actual, reference);
    expect(result.quantity.errors).toEqual([]);
    expect(result.quantity.convention_differences).toEqual([]);
  });

  describe("texto e interpretación comercial", () => {
    it("distingue exacto, otro orden y distinto", () => {
      const reference = ticket([line({ raw_text: "AIGUA MINERAL SOLAN 6 ud 0,99" })]);
      const reordered = compareNormalized(ticket([line({ raw_text: "AIGUA MINERAL 6 ud 0,99 SOLAN" })]), reference);
      expect(reordered.text).toMatchObject({ exact: 0, reordered: 1, different: [] });
      const different = compareNormalized(ticket([line({ raw_text: "AIGUA MINERAL SOLAN 6 ud 0,98" })]), reference);
      expect(different.text.different).toHaveLength(1);
    });

    it("espacios y saltos de línea no son diferencias", () => {
      const reference = ticket([line({ raw_text: "ARROZ   1\n  5,00" })]);
      expect(compareNormalized(ticket([line({ raw_text: "ARROZ 1 5,00" })]), reference).text.exact).toBe(1);
    });

    it("un nombre comercial distinto se informa, sin ser error de lectura", () => {
      const result = compareNormalized(ticket([line({ product_name: "Arroz largo" })]), ticket([line({ product_name: "Arroz" })]));
      expect(result.commercial.differences[0]).toMatchObject({ field: "product_name" });
      expect(result.lines.correct).toBe(1);
    });
  });

  it("no modifica la referencia ni el resultado", () => {
    const reference = referenceJson();
    const actual = referenceJson();
    const before = JSON.stringify([reference, actual]);
    compareNormalized(actual, reference);
    expect(JSON.stringify([reference, actual])).toBe(before);
  });
});

describe("configuración y aislamiento", () => {
  const repo = path.resolve(__dirname, "..");

  it("el tope de salida y la reserva suben juntos", () => {
    expect(OPENAI_MAX_OUTPUT_TOKENS).toBe(32_000);
    expect(openAICallReserveUsd("gpt-6-luna")).toBeCloseTo(0.0432, 6);
  });

  it("la huella cambia solo si cambian las instrucciones", () => {
    expect(promptVersion()).toMatch(/^[0-9a-f]{12}$/);
    expect(promptVersion()).toBe(promptVersion());
  });

  it("no hay rutas personales ni acceso a Supabase en el laboratorio", () => {
    for (const file of ["collection.ts", "collection-run.ts", "vitest.collection.config.ts"]) {
      const source = readFileSync(path.join(repo, "lab", file), "utf-8");
      expect(source, file).not.toMatch(/C:\\|Users[\\/]|OneDrive/);
      const imports = source.match(/^import .*$/gm)?.join("\n") ?? "";
      expect(imports, file).not.toMatch(/supabase|persist|adapter/);
    }
  });

  it("los documentos reales y resultados quedan excluidos de Git", () => {
    const ignored = (file: string) => {
      try {
        execFileSync("git", ["check-ignore", "-q", file], { cwd: repo });
        return true;
      } catch {
        return false;
      }
    };
    for (const file of [
      ".env.local",
      "lab/tickets/ticket-01/original.pdf",
      "lab/tickets/openai-ledger.json",
      "lab/tickets/collection-authorized.json",
      "lab/otro/ticket.pdf",
      "cualquier/MD_LAB_RESULTADO_1.json",
      "MD_LAB_INFORME_GLOBAL_1.md",
    ]) {
      expect(ignored(file), file).toBe(true);
    }
    expect(ignored("lab/synthetic/peso.json")).toBe(false);
    expect(ignored("lab/collection.ts")).toBe(false);
  });
});
