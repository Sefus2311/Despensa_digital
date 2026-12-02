import { describe, expect, it } from "vitest";
import { describeConfirmationTarget, formatPendingProposalsHeading } from "./proposals";

describe("describeConfirmationTarget", () => {
  it("nombra el texto del ticket, el supermercado y el producto propuesto", () => {
    expect(
      describeConfirmationTarget({
        retailer: "MERCADONA",
        raw_name: "LECHE ENTERA HCDO",
        proposed_canonical_name: "Leche entera",
      })
    ).toBe(
      "Confirmación esperada: que «LECHE ENTERA HCDO» de MERCADONA es «Leche entera». Solo cuenta el nombre del producto, no la categoría, la marca ni el envase."
    );
  });
});

describe("formatPendingProposalsHeading", () => {
  it("usa el plural con 0", () => {
    expect(formatPendingProposalsHeading(0)).toBe("0 Propuestas pendientes");
  });

  it("usa el singular con 1", () => {
    expect(formatPendingProposalsHeading(1)).toBe("1 Propuesta pendiente");
  });

  it("usa el plural con varias", () => {
    expect(formatPendingProposalsHeading(23)).toBe("23 Propuestas pendientes");
  });
});
