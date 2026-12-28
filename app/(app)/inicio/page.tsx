import Link from "next/link";
import { Card } from "@/components/Card";
import { getCurrentUserAndHome } from "@/lib/home";
import { PendingInvitations } from "@/components/PendingInvitations";
import { formatCurrency } from "@/lib/format";
import { getMonthBoundaries, summarizeSpendingByStore } from "@/lib/spending";

export default async function InicioPage() {
  const { supabase, user, homeId } = await getCurrentUserAndHome();

  // Mismo cálculo que Control del gasto (lib/spending.ts) para el mes en
  // curso -- solo el total, para la vista previa de la tarjeta.
  const { start: monthStart, end: monthEnd } = getMonthBoundaries(new Date());

  // Consultas independientes: a la vez, para esperar solo a la más lenta.
  const [
    { data: monthRows },
    { count: pantryCount },
    { count: shoppingListPendingCount },
    { data: invitations },
  ] = await Promise.all([
    supabase
      .from("receipts")
      .select("store_key, store_name, total_amount")
      .eq("home_id", homeId)
      .eq("status", "reviewed")
      .gte("purchase_date", monthStart)
      .lt("purchase_date", monthEnd),
    // Mismo criterio que /despensa: sólo cuenta productos ya validados por el
    // intérprete (con alias aprobado), no cualquier línea de ticket. Solo el
    // recuento -- head: true no trae filas.
    supabase.rpc("get_home_pantry", { p_home_id: homeId }, { count: "exact", head: true }),
    // También solo el recuento.
    supabase
      .from("shopping_list_items")
      .select("id", { count: "exact", head: true })
      .eq("home_id", homeId)
      .eq("is_checked", false),
    supabase
      .from("home_invitations")
      .select("id, home_name")
      .eq("invited_email", (user.email ?? "").toLowerCase())
      .eq("status", "pending")
      .order("created_at", { ascending: true }),
  ]);
  const monthSpending = summarizeSpendingByStore(monthRows ?? []);
  const productCount = pantryCount ?? 0;

  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="text-2xl font-semibold font-display">Inicio</h1>
      </header>

      <PendingInvitations
        invitations={(invitations ?? []).map((i) => ({ id: i.id, homeName: i.home_name }))}
      />

      <Card>
        <h2 className="font-medium mb-1">Próximamente necesitarás</h2>
        <p className="text-[15px] text-[var(--color-muted)]">
          Todavía necesitamos más compras para aprender tu consumo.
        </p>
      </Card>

      <Link href="/recetas">
        <Card>
          <h2 className="font-medium mb-1">¿Qué puedo cocinar?</h2>
          <p className="text-[15px] text-[var(--color-muted)]">
            Consulta tus recetas y comprueba qué puedes cocinar con tu despensa.
          </p>
        </Card>
      </Link>

      <Link href="/despensa">
        <Card>
          <h2 className="font-medium mb-1">Mi despensa</h2>
          <p className="text-[15px] text-[var(--color-muted)]">
            {productCount ?? 0} producto{productCount === 1 ? "" : "s"}{" "}
            registrado{productCount === 1 ? "" : "s"}.
          </p>
        </Card>
      </Link>

      <Link href="/lista-compra">
        <Card>
          <h2 className="font-medium mb-1">Lista de la compra</h2>
          <p className="text-[15px] text-[var(--color-muted)]">
            {shoppingListPendingCount ?? 0} producto{shoppingListPendingCount === 1 ? "" : "s"}{" "}
            por comprar.
          </p>
        </Card>
      </Link>

      <Link href="/gasto">
        <Card>
          <h2 className="font-medium mb-1">Control del gasto</h2>
          <p className="text-[15px] text-[var(--color-muted)]">
            {formatCurrency(monthSpending.total)} este mes.
          </p>
        </Card>
      </Link>
    </div>
  );
}
