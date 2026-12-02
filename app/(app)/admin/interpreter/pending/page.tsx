import { ProposalCard } from "@/components/admin/ProposalCard";
import { getCurrentUserAndHome } from "@/lib/home";
import { formatPendingProposalsHeading, sortPendingProposals } from "@/lib/interpreter/proposals";
import { loadConflictCauses, loadProposalTicketIds } from "@/lib/interpreter/repository";
import type { InterpreterProposal } from "@/lib/types/database";

// El acceso mínimo (delegate/admin) ya lo exige app/(app)/admin/layout.tsx.
export default async function AdminInterpreterPendingPage() {
  const { supabase, homeId } = await getCurrentUserAndHome();
  // `count` es el total real de pendientes, sin el límite de 100 de la lista.
  // Aprobar/rechazar revalidan esta ruta (revalidateInterpreterPaths), así que
  // la cifra se recalcula sola tras cada acción.
  const { data, error, count } = await supabase
    .from("interpreter_proposals")
    .select("*", { count: "exact" })
    .in("status", ["pending", "conflict"])
    .limit(100);

  const proposals = sortPendingProposals((data ?? []) as InterpreterProposal[]);
  const [conflictCauses, ticketIds] = await Promise.all([
    loadConflictCauses(supabase, proposals),
    loadProposalTicketIds(supabase, homeId, proposals),
  ]);

  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="text-2xl font-semibold font-display">
          {error || count === null ? "Propuestas pendientes" : formatPendingProposalsHeading(count)}
        </h1>
        <p className="text-[15px] text-[var(--color-muted)]">
          Ordenadas por conflictos, confirmaciones, confianza IA y antigüedad.
        </p>
      </header>

      {error && <p className="text-[15px] text-[var(--color-danger-text)]">No se pudieron cargar las propuestas.</p>}
      {!error && proposals.length === 0 && (
        <p className="text-[15px] text-[var(--color-muted)]">No hay propuestas pendientes.</p>
      )}

      <div className="flex flex-col gap-3">
        {proposals.map((p) => (
          <ProposalCard key={p.id} proposal={p} conflictCause={conflictCauses.get(p.id)}
            ticketId={ticketIds.get(p.id)}
          />
        ))}
      </div>
    </div>
  );
}
