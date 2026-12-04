// Comprobaciones del documento original asociado a un ticket importado (PDF o
// foto). Lógica pura (sin red ni Supabase): la usan el cliente (feedback
// inmediato) y el servidor (autoritativa), igual que validate.ts.
//
// El formato real lo decide la firma del archivo, no la extensión ni el tipo
// que informa el navegador: una foto llamada .jpg que en realidad es WebP se
// acepta y se guarda como .webp. La extensión (o el tipo que informa el
// navegador) solo tiene que ser una de las admitidas. Los bytes se guardan tal
// cual, sin convertir ni recomprimir.

/** Mismo tope que la subida normal de tickets (uploadReceipt). */
export const RECEIPT_DOCUMENT_MAX_BYTES = 15 * 1024 * 1024;

/** Bytes iniciales que hace falta leer para reconocer cualquier formato admitido (WebP necesita 12). */
export const RECEIPT_DOCUMENT_SIGNATURE_BYTES = 12;

export type ReceiptDocumentType = "application/pdf" | "image/jpeg" | "image/png" | "image/webp";

const EXTENSION_BY_TYPE: Record<ReceiptDocumentType, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const ALLOWED_EXTENSIONS = ["pdf", "jpg", "jpeg", "png", "webp"];

/** Valor para el `accept` del selector de archivos. */
export const RECEIPT_DOCUMENT_ACCEPT =
  "application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp";

const UNSUPPORTED_FORMAT = "Formato no admitido. Adjunta un PDF o una foto JPG, PNG o WEBP.";

export interface DocumentFileInfo {
  name: string;
  type: string;
  size: number;
}

export type ReceiptDocumentCheck =
  | { ok: true; type: ReceiptDocumentType; extension: string }
  | { ok: false; error: string };

function startsWith(head: Uint8Array, bytes: number[], offset = 0): boolean {
  return head.length >= offset + bytes.length && bytes.every((byte, i) => head[offset + i] === byte);
}

/** Formato real según la firma: %PDF-, FFD8FF (JPEG), firma PNG o "RIFF"...."WEBP". */
export function detectReceiptDocumentType(head: Uint8Array): ReceiptDocumentType | null {
  if (startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (startsWith(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  return null;
}

/**
 * Comprueba el documento y devuelve su formato real (tipo MIME + extensión con
 * la que se guarda) o el mensaje de error en español.
 * `head` = primeros bytes del archivo (RECEIPT_DOCUMENT_SIGNATURE_BYTES).
 */
export function checkReceiptDocument(file: DocumentFileInfo, head: Uint8Array): ReceiptDocumentCheck {
  if (file.size === 0) return { ok: false, error: "El documento está vacío." };
  if (file.size > RECEIPT_DOCUMENT_MAX_BYTES) {
    return { ok: false, error: "El documento es demasiado grande (máximo 15 MB)." };
  }

  // Basta con que la extensión o el tipo que informa el navegador sean de los
  // admitidos (algunos navegadores no informan el tipo).
  const name = file.name.toLowerCase();
  const allowedExtension = name.includes(".") && ALLOWED_EXTENSIONS.includes(name.split(".").pop() ?? "");
  const allowedType = Object.hasOwn(EXTENSION_BY_TYPE, file.type);
  if (!allowedExtension && !allowedType) {
    return { ok: false, error: UNSUPPORTED_FORMAT };
  }

  const type = detectReceiptDocumentType(head);
  if (!type) {
    return { ok: false, error: "El archivo adjunto está dañado o no es un PDF ni una imagen válida." };
  }
  return { ok: true, type, extension: EXTENSION_BY_TYPE[type] };
}

/** SHA-256 en hexadecimal (Web Crypto: disponible en el navegador y en Node). */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const buffer = bytes instanceof Uint8Array ? (bytes.slice().buffer as ArrayBuffer) : bytes;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
