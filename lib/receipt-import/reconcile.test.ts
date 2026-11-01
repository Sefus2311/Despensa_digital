import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { toImportPayload } from "./adapter";
import { validImportJson } from "./fixtures";
import { importReceipt } from "./persist";
import { hasAtMostTwoDecimals, lineAmountCents, reconcileReceipt, type ReconcileResult } from "./reconcile";
import { validateReceiptImport } from "./validate";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const TODAY = "2026-10-31";
const reconcile = (input: unknown) => reconcileReceipt(input, { today: TODAY });
const codes = (result: ReconcileResult) => result.findings.map((f) => f.code);

function ticket(lines: Json[], total: number, extra: Json = {}): Json {
  return {
    schema: "receipt_interpretation_v1",
    schema_version: "1.1",
    receipt: { supermarket: "SUPER EJEMPLO", purchase_date: "2026-10-01", total, ...(extra.receipt ?? {}) },
    lines,
    ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== "receipt")),
  };
}

function line(fields: Json = {}): Json {
  return {
    line_number: 1,
    raw_text: "PRODUCTO DE PRUEBA",
    product_name: "Producto de prueba",
    category: "VARIOS",
    purchase_quantity: 1,
    unit: "ud.",
    total_price: 5,
    ...fields,
  };
}

describe("compatibilidad con los JSON anteriores", () => {
  it("el fixture y el ejemplo 1.0 siguen siendo válidos y además concilian", () => {
    expect(validateReceiptImport(validImportJson()).ok).toBe(true);
    expect(reconcile(validImportJson()).status).toBe("consistent");

    const example = JSON.parse(
      readFileSync(path.resolve(__dirname, "../../docs/examples/receipt_interpretation_v1.example.json"), "utf-8")
    );
    expect(validateReceiptImport(example).ok).toBe(true);
    expect(reconcile(example).status).toBe("consistent");
  });

  it("el modo por defecto sigue siendo el del importador real", () => {
    const kg = ticket([line({ unit: "kg" })], 5);
    expect(validateReceiptImport(kg).ok).toBe(false);
    expect(validateReceiptImport(ticket([line()], 4)).ok).toBe(false);
    expect(validateReceiptImport(ticket([line()], -5)).ok).toBe(false);
    expect(validateReceiptImport(ticket([], 0, { returns: [{}] })).ok).toBe(false);
  });

  it("el importador actual rechaza un JSON 1.1 con descuento general o devolución", () => {
    const general = ticket([line()], 4, {
      general_discounts: [{ raw_text: "CUPON", type: "coupon", amount: 1 }],
    });
    const devolucion = ticket([line()], 4, {
      returns: [{ raw_text: "DEV", quantity: 1, unit: "ud.", amount: 1 }],
    });
    expect(validateReceiptImport(general).ok).toBe(false);
    expect(validateReceiptImport(devolucion).ok).toBe(false);
  });

  it("el importador actual acepta el descuento por línea, con el neto y sin guardar el bruto", () => {
    const json = ticket([line({ gross_price: 6, line_discount: 1 })], 5);
    const result = validateReceiptImport(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const payload = toImportPayload(result.data);
    expect(payload.lines[0].total_price).toBe(5);
    expect(JSON.stringify(payload)).not.toMatch(/gross_price|line_discount/);
  });
});

describe("importes negativos y devoluciones", () => {
  it("una línea negativa no es una compra ni una devolución", () => {
    const result = reconcile(ticket([line({ total_price: -5 })], -5));
    expect(result.status).toBe("invalid");
    expect(result.findings[0].message).toMatch(/precio total no puede ser negativo/);
    expect(reconcile(ticket([line({ purchase_quantity: -1 })], 5)).status).toBe("invalid");
  });

  it("la devolución resta del total y queda en su propio bloque", () => {
    const result = reconcile(
      ticket([line()], 3.8, { returns: [{ raw_text: "DEV LECHE", quantity: 1, unit: "ud.", amount: 1.2 }] })
    );
    expect(result.status).toBe("consistent");
    expect(result.totals?.returns_cents).toBe(120);
    expect(result.data?.lines).toHaveLength(1);
    expect(result.returns).toHaveLength(1);
  });

  it("un ticket solo de devolución se puede representar", () => {
    const result = reconcile(ticket([], -1.2, { returns: [{ raw_text: "DEV", quantity: 1, unit: "ud.", amount: 1.2 }] }));
    expect(result.status).toBe("consistent");
    expect(result.totals?.expected_total_cents).toBe(-120);
  });

  it("una devolución nunca llega a lo que se enviaría a inventario", () => {
    const result = reconcile(
      ticket([line()], 3.8, { returns: [{ raw_text: "DEV LECHE", quantity: 1, unit: "ud.", amount: 1.2 }] })
    );
    const payload = toImportPayload(result.data!);
    expect(payload.lines).toHaveLength(1);
    expect(JSON.stringify(payload)).not.toMatch(/DEV LECHE/);
  });

  it("la devolución exige importe y cantidad positivos", () => {
    for (const fields of [{ amount: -1.2, quantity: 1 }, { amount: 1.2, quantity: 0 }]) {
      const result = reconcile(ticket([line()], 3.8, { returns: [{ raw_text: "DEV", unit: "ud.", ...fields }] }));
      expect(result.status).toBe("invalid");
    }
  });
});

describe("descuentos", () => {
  it("descuento por línea: bruto − descuento = neto", () => {
    const result = reconcile(ticket([line({ gross_price: 6, line_discount: 1, discount_text: "OFERTA" })], 5));
    expect(result.status).toBe("consistent");
    expect(result.totals?.expected_total_cents).toBe(500);
  });

  it("el descuento por línea no se resta dos veces del total", () => {
    const result = reconcile(ticket([line({ gross_price: 6, line_discount: 1 })], 4));
    expect(codes(result)).toContain("E5_TOTAL");
    expect(result.totals?.expected_total_cents).toBe(500);
  });

  it("detecta un bruto, descuento y neto incoherentes", () => {
    expect(codes(reconcile(ticket([line({ gross_price: 6, line_discount: 2 })], 5)))).toContain("E3_LINE_DISCOUNT");
    expect(codes(reconcile(ticket([line({ gross_price: 6 })], 5)))).toContain("E3_LINE_DISCOUNT");
    expect(codes(reconcile(ticket([line({ gross_price: 1, line_discount: 2 })], 5)))).toContain(
      "E3_DISCOUNT_EXCEEDS_GROSS"
    );
  });

  it("el descuento general resta del total sin alterar las líneas", () => {
    const result = reconcile(ticket([line()], 4, { general_discounts: [{ raw_text: "CUPON", type: "coupon", amount: 1 }] }));
    expect(result.status).toBe("consistent");
    expect(result.data?.lines[0].total_price).toBe(5);
    expect(result.totals?.general_discounts_cents).toBe(100);
  });

  it("descuentos de línea y general juntos", () => {
    const result = reconcile(
      ticket([line({ gross_price: 6, line_discount: 1 })], 4, {
        general_discounts: [{ raw_text: "CUPON", type: "coupon", amount: 1 }],
      })
    );
    expect(result.status).toBe("consistent");
  });

  it("avisa si el mismo descuento figura en la línea y como general", () => {
    const result = reconcile(
      ticket([line({ gross_price: 6, line_discount: 1, discount_text: "Cupón  1" })], 4, {
        general_discounts: [{ raw_text: "cupón 1", type: "coupon", amount: 1 }],
      })
    );
    expect(result.status).toBe("needs_review");
    expect(codes(result)).toContain("E6_POSSIBLE_DOUBLE_DISCOUNT");
  });

  it("la lista antigua `discounts` no suma aunque traiga importes", () => {
    const result = reconcile(ticket([line()], 5, { discounts: [{ amount: 1, description: "ya incluido" }] }));
    expect(result.status).toBe("consistent");
    expect(result.totals?.expected_total_cents).toBe(500);
    expect(codes(result)).toContain("E7_LEGACY_DISCOUNTS_IGNORED");
  });

  it("una tarjeta regalo o un vale no son descuentos", () => {
    for (const type of ["gift_card", "voucher"]) {
      const result = reconcile(ticket([line()], 4, { general_discounts: [{ raw_text: "VALE", type, amount: 1 }] }));
      expect(result.status).toBe("invalid");
      expect(result.findings[0].message).toMatch(/forma de pago/);
    }
  });

  it("rechaza descuentos generales mal formados", () => {
    for (const item of [{ type: "coupon", amount: 1 }, { raw_text: "X", amount: 1 }, { raw_text: "X", type: "coupon", amount: -1 }]) {
      expect(reconcile(ticket([line()], 5, { general_discounts: [item] })).status).toBe("invalid");
    }
    expect(reconcile(ticket([line()], 5, { general_discounts: "1 euro" })).status).toBe("invalid");
  });
});

describe("anulaciones en caja", () => {
  const anulada = (fields: Json = {}) => ({
    raw_text: "PRODUCTO 1 ud -5,00",
    original_raw_text: "PRODUCTO 2 ud 10,00",
    quantity: 1,
    charged_amount: 10,
    voided_amount: 5,
    remaining_line_number: 1,
    ...fields,
  });

  it("una anulación parcial: lines lleva lo comprado y la anulación no suma", () => {
    const result = reconcile(ticket([line()], 5, { voided_lines: [anulada()] }));
    expect(result.status).toBe("consistent");
    expect(result.totals?.expected_total_cents).toBe(500);
    expect(result.voided_lines).toHaveLength(1);
  });

  it("una anulación completa no necesita línea", () => {
    const result = reconcile(
      ticket([line()], 5, {
        voided_lines: [anulada({ charged_amount: 0.95, voided_amount: 0.95, remaining_line_number: null })],
      })
    );
    expect(result.status).toBe("consistent");
  });

  it("no se resta del total aunque el total lo pareciera pedir", () => {
    expect(codes(reconcile(ticket([line()], 0, { voided_lines: [anulada()] })))).toContain("E5_TOTAL");
  });

  it("lo que queda debe coincidir con una línea real", () => {
    expect(codes(reconcile(ticket([line()], 5, { voided_lines: [anulada({ voided_amount: 4 })] })))).toContain(
      "E8_VOID_REMAINDER"
    );
    expect(codes(reconcile(ticket([line()], 5, { voided_lines: [anulada({ remaining_line_number: 9 })] })))).toContain(
      "E8_VOID_REMAINDER"
    );
  });

  it("no se puede anular más de lo cobrado", () => {
    expect(codes(reconcile(ticket([line()], 5, { voided_lines: [anulada({ voided_amount: 11 })] })))).toContain(
      "E8_VOID_EXCEEDS_CHARGE"
    );
  });

  it("rechaza anulaciones mal formadas", () => {
    for (const fields of [{ raw_text: "" }, { voided_amount: -5 }, { quantity: 0 }, { remaining_line_number: "1" }]) {
      expect(reconcile(ticket([line()], 5, { voided_lines: [anulada(fields)] })).status).toBe("invalid");
    }
    expect(reconcile(ticket([line()], 5, { voided_lines: "x" })).status).toBe("invalid");
  });

  it("el importador actual lo acepta, y la anulación no llega a lo que se guardaría", () => {
    const result = validateReceiptImport(ticket([line()], 5, { voided_lines: [anulada()] }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(JSON.stringify(toImportPayload(result.data))).not.toMatch(/-5,00|voided/);
  });
});

describe("céntimos y total", () => {
  it("suma en céntimos, sin errores de coma flotante", () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    const result = reconcile(ticket([line({ total_price: 0.1 }), line({ line_number: 2, total_price: 0.2 })], 0.3));
    expect(result.status).toBe("consistent");
    expect(result.totals?.lines_net_cents).toBe(30);
  });

  it("rechaza importes con más de 2 decimales", () => {
    expect(hasAtMostTwoDecimals(19.99)).toBe(true);
    expect(hasAtMostTwoDecimals(2.525)).toBe(false);
    expect(codes(reconcile(ticket([line({ total_price: 2.525 })], 2.53)))).toContain("E1_DECIMALS");
  });

  it("un descuadre de 1 céntimo es inválido aunque el JSON diga que cuadra", () => {
    const result = reconcile(ticket([line()], 5.01, { validation: { totals_match: true } }));
    expect(result.status).toBe("invalid");
    expect(result.findings.find((f) => f.code === "E5_TOTAL")).toMatchObject({
      expected_cents: 500,
      actual_cents: 501,
    });
  });

  it("no se fía de totals_match: false si el total cuadra", () => {
    expect(reconcile(ticket([line()], 5, { validation: { totals_match: false } })).status).toBe("consistent");
  });

  it("el ajuste de redondeo cuadra el total, pero siempre pide revisión", () => {
    const result = reconcile(ticket([line()], 5.01, { receipt: { rounding_adjustment: 0.01 } }));
    expect(result.status).toBe("needs_review");
    expect(codes(result)).toContain("E5_ROUNDING_ADJUSTMENT");
  });
});

describe("cantidad × precio y productos al peso", () => {
  it("calcula con enteros y redondea al céntimo", () => {
    expect(lineAmountCents(0.194, 12.99)).toBe(252);
    expect(lineAmountCents(194, 12.99, 1000)).toBe(252);
    expect(lineAmountCents(3, 1.1)).toBe(330);
  });

  it("peso en kg: conserva cantidad y unidad", () => {
    const result = reconcile(
      ticket([line({ purchase_quantity: 0.194, unit: "kg", unit_price: 12.99, price_basis: "kg", total_price: 2.52 })], 2.52)
    );
    expect(result.status).toBe("consistent");
    expect(result.data?.lines[0]).toMatchObject({ purchase_quantity: 0.194, unit: "kg" });
  });

  it("peso en gramos con precio por kg", () => {
    const ok = ticket([line({ purchase_quantity: 194, unit: "gr.", unit_price: 12.99, price_basis: "kg", total_price: 2.52 })], 2.52);
    expect(reconcile(ok).status).toBe("consistent");
  });

  it("el peso mal etiquetado (0,194 gr. a 12,99 €/kg) no pasa desapercibido", () => {
    const mal = ticket([line({ purchase_quantity: 0.194, unit: "gr.", unit_price: 12.99, price_basis: "kg", total_price: 2.52 })], 2.52);
    expect(codes(reconcile(mal))).toContain("E2_LINE_AMOUNT");
  });

  it("1 céntimo de diferencia es redondeo; 2 es un error", () => {
    const uno = reconcile(ticket([line({ purchase_quantity: 3, unit_price: 1.1, total_price: 3.31 })], 3.31));
    expect(uno.status).toBe("consistent");
    expect(codes(uno)).toContain("E2_ROUNDING");

    const dos = reconcile(ticket([line({ purchase_quantity: 3, unit_price: 1.1, total_price: 3.32 })], 3.32));
    expect(codes(dos)).toContain("E2_LINE_AMOUNT");
  });

  it("con descuento, cantidad × precio se compara con el bruto", () => {
    const result = reconcile(
      ticket([line({ purchase_quantity: 2, unit_price: 3, gross_price: 6, line_discount: 1, total_price: 5 })], 5)
    );
    expect(result.status).toBe("consistent");
  });

  it("si el precio no es comparable, lo anota sin inventar nada", () => {
    const result = reconcile(ticket([line({ purchase_quantity: 350, unit: "gr.", unit_price: 3.5, total_price: 3.5 })], 3.5));
    expect(result.status).toBe("consistent");
    expect(codes(result)).toContain("E2_NOT_COMPARABLE");
  });

  it("envase con peso y precio por unidad: cantidad × precio se comprueba", () => {
    const fields = { purchase_quantity: 2, unit: "gr.", inventory_quantity: 320, price_basis: "ud." };
    const ok = reconcile(ticket([line({ ...fields, unit_price: 1.6, total_price: 3.2 })], 3.2));
    expect(ok.status).toBe("consistent");
    expect(codes(ok)).not.toContain("E2_NOT_COMPARABLE");
    const mal = reconcile(ticket([line({ ...fields, unit_price: 1.6, total_price: 5 })], 5));
    expect(codes(mal)).toContain("E2_LINE_AMOUNT");
  });

  it("rechaza una base de precio desconocida", () => {
    expect(reconcile(ticket([line({ unit_price: 5, price_basis: "docena" })], 5)).status).toBe("invalid");
  });
});

describe("impuestos y subtotal: avisan, no invalidan", () => {
  it("un subtotal incoherente pide revisión", () => {
    const result = reconcile(ticket([line()], 5, { receipt: { subtotal: 4, tax_total: 0.5 } }));
    expect(result.status).toBe("needs_review");
    expect(codes(result)).toContain("E4_SUBTOTAL");
  });

  it("base, cuota y tipo coherentes no generan avisos", () => {
    const taxes = [{ rate: 10, taxable_base: 4.55, tax_amount: 0.45, total_with_tax: 5 }];
    const result = reconcile(ticket([line()], 5, { receipt: { subtotal: 4.55, tax_total: 0.45, taxes } }));
    expect(result.status).toBe("consistent");
  });

  it("un desglose incoherente por tipo pide revisión", () => {
    const taxes = [{ rate: 21, taxable_base: 4, tax_amount: 0.1, total_with_tax: 5 }];
    expect(codes(reconcile(ticket([line()], 5, { receipt: { taxes } })))).toEqual(
      expect.arrayContaining(["E4_TAX_TOTAL", "E4_TAX_RATE"])
    );
  });

  it("un desglose parcial no invalida el ticket", () => {
    const taxes = [{ rate: 4, taxable_base: 2.45, tax_amount: 0.1, total_with_tax: 2.55 }];
    expect(reconcile(ticket([line()], 5, { receipt: { taxes } })).status).toBe("consistent");
  });
});

describe("datos incompletos y errores claros", () => {
  it("devuelve mensajes comprensibles y sin totales", () => {
    const result = reconcile(ticket([line({ product_name: undefined, category: "COCHES" })], 5));
    expect(result.status).toBe("invalid");
    expect(result.totals).toBeNull();
    const text = result.findings.map((f) => f.message).join(" ");
    expect(text).toMatch(/product_name/);
    expect(text).toMatch(/«COCHES» no es una categoría oficial/);
  });

  it("sin productos ni devoluciones no hay ticket", () => {
    expect(reconcile(ticket([], 0)).findings[0].message).toBe("El ticket no contiene productos.");
  });

  it("sigue rechazando la casa en el fichero", () => {
    expect(reconcile({ ...ticket([line()], 5), home_id: "otra-casa" }).status).toBe("invalid");
  });

  it("sin fecha legible: pide revisión y sigue comprobando los importes", () => {
    const sinFecha = ticket([line()], 5, { receipt: { purchase_date: null } });
    const result = reconcile(sinFecha);
    expect(result.status).toBe("needs_review");
    expect(codes(result)).toContain("DATE_MISSING");
    expect(result.totals?.expected_total_cents).toBe(500);

    const descuadre = ticket([line()], 6, { receipt: { purchase_date: null } });
    expect(reconcile(descuadre).status).toBe("invalid");
  });

  it("el importador real sigue exigiendo la fecha", () => {
    const sinFecha = ticket([line()], 5, { receipt: { purchase_date: null } });
    const result = validateReceiptImport(sinFecha);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0].message).toMatch(/fecha de compra no es válida/);
  });

  it("una fecha mal formada sigue siendo un error, también en laboratorio", () => {
    for (const purchase_date of ["", "31/10/2026", "2026-02-31"]) {
      expect(reconcile(ticket([line()], 5, { receipt: { purchase_date } })).status).toBe("invalid");
    }
  });

  it("avisa de una fecha futura", () => {
    const result = reconcile(ticket([line()], 5, { receipt: { purchase_date: "2026-11-01" } }));
    expect(result.status).toBe("needs_review");
    expect(codes(result)).toContain("DATE_IN_FUTURE");
  });
});

describe("aislamiento: la validación no escribe en ningún sitio", () => {
  const moduleSource = (file: string) => readFileSync(path.resolve(__dirname, file), "utf-8");

  it("la conciliación y la validación no importan Supabase ni el persistidor", () => {
    for (const file of ["reconcile.ts", "validate.ts", "lab.test.ts"]) {
      const imports = moduleSource(file).match(/^import .*$/gm)?.join("\n") ?? "";
      expect(imports).not.toMatch(/supabase|persist/);
    }
  });

  it("ningún flujo de la app usa el modo laboratorio ni la conciliación", () => {
    const appRoots = ["../../app", "../../components"];
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name)) sources.push(readFileSync(full, "utf-8"));
      }
    };
    appRoots.forEach((root) => walk(path.resolve(__dirname, root)));
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(source).not.toMatch(/receipt-import\/reconcile|mode:\s*"lab"/);
    }
  });

  it("conciliar no llama a ningún cliente de base de datos", async () => {
    const rpc = vi.fn();
    const result = reconcile(ticket([line()], 5));
    expect(result.status).toBe("consistent");
    expect(rpc).not.toHaveBeenCalled();

    // El único camino de escritura sigue siendo importReceipt, y solo si se le llama.
    rpc.mockResolvedValue({ data: { status: "created", receipt_id: "r1" }, error: null });
    await importReceipt({ rpc }, "casa-1", toImportPayload(result.data!));
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
