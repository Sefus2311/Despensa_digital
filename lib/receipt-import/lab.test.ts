// Laboratorio de tickets (ver lab/README.md). Solo lee ficheros locales y escribe
// result.json en lab/tickets/, excluido de Git. Sin tickets reales, ese bloque se omite.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { reconcileReceipt, type ReconcileStatus } from "./reconcile";
import { validateReceiptImport } from "./validate";

const LAB = path.resolve(__dirname, "../../lab");
const TODAY = "2026-10-31";

const SYNTHETIC: Record<string, ReconcileStatus> = {
  "anulacion-caja.json": "consistent",
  "descuadre.json": "invalid",
  "descuento-general.json": "consistent",
  "descuento-linea.json": "consistent",
  "devolucion.json": "consistent",
  "doble-descuento.json": "needs_review",
  "peso.json": "consistent",
};

describe("laboratorio: casos sintéticos", () => {
  it("están todos los casos previstos, sin ficheros de más", () => {
    expect(readdirSync(path.join(LAB, "synthetic")).sort()).toEqual(Object.keys(SYNTHETIC).sort());
  });

  it.each(Object.entries(SYNTHETIC))("%s -> %s", (file, expected) => {
    const json = JSON.parse(readFileSync(path.join(LAB, "synthetic", file), "utf-8"));
    expect(reconcileReceipt(json, { today: TODAY }).status).toBe(expected);
  });
});

const ticketsDir = path.join(LAB, "tickets");
const tickets = existsSync(ticketsDir)
  ? readdirSync(ticketsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(path.join(ticketsDir, entry.name, "reference.json")))
      .map((entry) => entry.name)
  : [];

describe.skipIf(tickets.length === 0)("laboratorio: tickets reales", () => {
  it.each(tickets)("%s concilia con su JSON de referencia", (name) => {
    const dir = path.join(ticketsDir, name);
    const json = JSON.parse(readFileSync(path.join(dir, "reference.json"), "utf-8"));
    const result = reconcileReceipt(json);
    writeFileSync(
      path.join(dir, "result.json"),
      JSON.stringify(
        {
          status: result.status,
          totals: result.totals,
          findings: result.findings,
          // Solo informativo: se valida con las reglas del importador, sin importar nada.
          current_importer_accepts: validateReceiptImport(json).ok,
        },
        null,
        2
      )
    );
    expect(result.findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  it.each(tickets)("%s: alterar un importe en 1 céntimo se detecta", (name) => {
    const altered = JSON.parse(readFileSync(path.join(ticketsDir, name, "reference.json"), "utf-8"));
    altered.lines[0].total_price = Math.round(altered.lines[0].total_price * 100 + 1) / 100;
    expect(reconcileReceipt(altered).status).toBe("invalid");
  });
});
