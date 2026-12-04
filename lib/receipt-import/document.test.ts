import { describe, expect, it } from "vitest";
import {
  RECEIPT_DOCUMENT_MAX_BYTES,
  checkReceiptDocument,
  detectReceiptDocumentType,
  sha256Hex,
} from "./document";

const PDF_HEAD = new TextEncoder().encode("%PDF-1.7");
const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
// Cabecera real del caso de Consum (261203_CONSUM_406933.jpg): RIFF....WEBP
const WEBP_HEAD = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x14, 0x0b, 0x01, 0x00, 0x57, 0x45, 0x42, 0x50]);

describe("checkReceiptDocument", () => {
  const pdf = { name: "ticket.pdf", type: "application/pdf", size: 120_000 };

  it("acepta un PDF normal", () => {
    expect(checkReceiptDocument(pdf, PDF_HEAD)).toEqual({ ok: true, type: "application/pdf", extension: "pdf" });
  });

  it("acepta un PDF sin tipo MIME si la extensión es .pdf (algunos navegadores no lo informan)", () => {
    expect(checkReceiptDocument({ ...pdf, type: "" }, PDF_HEAD).ok).toBe(true);
  });

  it("acepta un PDF sin extensión si el navegador informa application/pdf", () => {
    expect(checkReceiptDocument({ ...pdf, name: "ticket" }, PDF_HEAD).ok).toBe(true);
  });

  it("acepta JPEG (.jpg y .jpeg), PNG y WebP y devuelve su formato real", () => {
    expect(checkReceiptDocument({ name: "t.jpg", type: "image/jpeg", size: 1000 }, JPEG_HEAD)).toEqual({
      ok: true,
      type: "image/jpeg",
      extension: "jpg",
    });
    expect(checkReceiptDocument({ name: "t.JPEG", type: "image/jpeg", size: 1000 }, JPEG_HEAD)).toEqual({
      ok: true,
      type: "image/jpeg",
      extension: "jpg",
    });
    expect(checkReceiptDocument({ name: "t.png", type: "image/png", size: 1000 }, PNG_HEAD)).toEqual({
      ok: true,
      type: "image/png",
      extension: "png",
    });
    expect(checkReceiptDocument({ name: "t.webp", type: "image/webp", size: 1000 }, WEBP_HEAD)).toEqual({
      ok: true,
      type: "image/webp",
      extension: "webp",
    });
  });

  it("un .jpg cuyo contenido es WebP se acepta y se guarda como WebP (manda la firma)", () => {
    const consum = { name: "261203_CONSUM_406933.jpg", type: "image/jpeg", size: 68_380 };
    expect(checkReceiptDocument(consum, WEBP_HEAD)).toEqual({ ok: true, type: "image/webp", extension: "webp" });
  });

  it("un .pdf cuyo contenido es una imagen admitida se guarda con su formato real", () => {
    expect(checkReceiptDocument(pdf, PNG_HEAD)).toEqual({ ok: true, type: "image/png", extension: "png" });
  });

  it("rechaza extensiones y tipos no admitidos (aunque la firma lo fuera)", () => {
    for (const file of [
      { name: "foto.heic", type: "image/heic", size: 1000 },
      { name: "foto.gif", type: "image/gif", size: 1000 },
      { name: "ticket.txt", type: "text/plain", size: 1000 },
      { name: "ticket", type: "", size: 1000 },
    ]) {
      const result = checkReceiptDocument(file, JPEG_HEAD);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/Formato no admitido/);
    }
  });

  it("rechaza un archivo vacío", () => {
    const result = checkReceiptDocument({ ...pdf, size: 0 }, PDF_HEAD);
    expect(!result.ok && result.error).toMatch(/vacío/);
  });

  it("rechaza un documento de más de 15 MB", () => {
    const tooBig = checkReceiptDocument({ ...pdf, size: RECEIPT_DOCUMENT_MAX_BYTES + 1 }, PDF_HEAD);
    expect(!tooBig.ok && tooBig.error).toMatch(/demasiado grande/);
    expect(checkReceiptDocument({ ...pdf, size: RECEIPT_DOCUMENT_MAX_BYTES }, PDF_HEAD).ok).toBe(true);
  });

  it("rechaza un archivo con extensión admitida cuyo contenido no es ninguno de los formatos (dañado)", () => {
    const texto = new TextEncoder().encode("hola mundo!!");
    for (const name of ["ticket.pdf", "ticket.jpg", "ticket.png", "ticket.webp"]) {
      const result = checkReceiptDocument({ name, type: "", size: 1000 }, texto);
      expect(!result.ok && result.error).toMatch(/dañado/);
    }
  });
});

describe("detectReceiptDocumentType", () => {
  it("reconoce las firmas solo al inicio", () => {
    expect(detectReceiptDocumentType(PDF_HEAD)).toBe("application/pdf");
    expect(detectReceiptDocumentType(JPEG_HEAD)).toBe("image/jpeg");
    expect(detectReceiptDocumentType(PNG_HEAD)).toBe("image/png");
    expect(detectReceiptDocumentType(WEBP_HEAD)).toBe("image/webp");
    expect(detectReceiptDocumentType(new TextEncoder().encode("xx%PDF-"))).toBeNull();
    expect(detectReceiptDocumentType(new Uint8Array([0x25, 0x50]))).toBeNull();
  });

  it("un RIFF que no es WebP (p. ej. WAV) no se acepta", () => {
    expect(detectReceiptDocumentType(new TextEncoder().encode("RIFF\0\0\0\0WAVE"))).toBeNull();
    expect(detectReceiptDocumentType(WEBP_HEAD.subarray(0, 8))).toBeNull();
  });
});

describe("sha256Hex", () => {
  it("calcula el SHA-256 en hexadecimal (vector conocido de 'abc')", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });

  it("mismo contenido, mismo hash; distinto contenido, distinto hash", async () => {
    const a = await sha256Hex(new TextEncoder().encode("ticket-1"));
    expect(await sha256Hex(new TextEncoder().encode("ticket-1"))).toBe(a);
    expect(await sha256Hex(new TextEncoder().encode("ticket-2"))).not.toBe(a);
  });
});
