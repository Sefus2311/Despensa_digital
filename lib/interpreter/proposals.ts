import type { InterpreterProposal } from "@/lib/types/database";

// Qué cuenta como confirmación: submit_interpreter_proposal (0013) suma una
// cuando llega el mismo nombre de producto para el mismo texto y supermercado;
// categoría, marca y envase no se comparan.
export function describeConfirmationTarget(
  proposal: Pick<InterpreterProposal, "retailer" | "raw_name" | "proposed_canonical_name">
): string {
  return `Confirmación esperada: que «${proposal.raw_name}» de ${proposal.retailer} es «${proposal.proposed_canonical_name}». Solo cuenta el nombre del producto, no la categoría, la marca ni el envase.`;
}

/** Línea de ticket candidata a ser el origen de una propuesta. */
export interface ProposalTicketCandidate {
  rawName: string;
  storeName: string;
  receiptId: string;
  purchaseDate: string | null;
}

/** Misma clave para propuesta y línea de ticket: supermercado + texto exacto. */
export function proposalTicketKey(retailer: string, rawName: string): string {
  return `${retailer}::${rawName}`;
}

/**
 * Ticket de cada clave: si el mismo texto aparece en varios, el de compra más
 * reciente (los que no tienen fecha, al final).
 */
export function pickLatestTicketByKey(candidates: ProposalTicketCandidate[]): Map<string, string> {
  const latest = new Map<string, ProposalTicketCandidate>();
  for (const candidate of candidates) {
    const key = proposalTicketKey(candidate.storeName, candidate.rawName);
    const current = latest.get(key);
    if (!current || (candidate.purchaseDate ?? "") > (current.purchaseDate ?? "")) {
      latest.set(key, candidate);
    }
  }
  return new Map([...latest].map(([key, candidate]) => [key, candidate.receiptId]));
}

// Encabezado de /admin/interpreter/pending: "1 Propuesta pendiente",
// "23 Propuestas pendientes" (0 también en plural).
export function formatPendingProposalsHeading(count: number): string {
  return count === 1 ? "1 Propuesta pendiente" : `${count} Propuestas pendientes`;
}

// Orden compartido por /admin/interpreter (pestaña "Validar") y
// /admin/interpreter/pending: conflictos primero, luego más conflictos de
// usuario, más confirmaciones, mayor confianza IA y, por último, más
// antiguas primero -- prioriza lo que más necesita atención de un moderador.
export function sortPendingProposals(proposals: InterpreterProposal[]): InterpreterProposal[] {
  return [...proposals].sort((a, b) => {
    if ((a.status === "conflict") !== (b.status === "conflict")) {
      return a.status === "conflict" ? -1 : 1;
    }
    if (a.user_conflicts !== b.user_conflicts) return b.user_conflicts - a.user_conflicts;
    if (a.user_confirmations !== b.user_confirmations) return b.user_confirmations - a.user_confirmations;
    const aConf = a.ai_confidence ?? -1;
    const bConf = b.ai_confidence ?? -1;
    if (aConf !== bConf) return bConf - aConf;
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
  });
}
