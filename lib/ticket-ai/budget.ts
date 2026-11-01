// Control preventivo de gasto del laboratorio. Lógica pura: no sabe de proveedores
// ni de ficheros. Es una estimación local, no una garantía de facturación.

export interface BudgetAttempt {
  ticket: string;
  /** Coste reservado antes de llamar; se sustituye por el real si se conoce. */
  cost_usd: number;
  /** false: la llamada falló o se interrumpió, y cuenta por lo reservado. */
  settled: boolean;
  started_at: string;
}

export interface BudgetLedger {
  budget_usd: number;
  attempts: BudgetAttempt[];
}

export const MAX_ATTEMPTS_PER_TICKET = 2;

export function spentUsd(ledger: BudgetLedger): number {
  return ledger.attempts.reduce((sum, attempt) => sum + attempt.cost_usd, 0);
}

/** Devuelve el motivo por el que no se puede llamar, o null si se puede. */
export function budgetBlock(ledger: BudgetLedger, ticket: string, reserveUsd: number): string | null {
  const attempts = ledger.attempts.filter((attempt) => attempt.ticket === ticket).length;
  if (attempts >= MAX_ATTEMPTS_PER_TICKET) {
    return `${ticket} ya tiene ${attempts} interpretaciones, el máximo autorizado.`;
  }
  const projected = spentUsd(ledger) + reserveUsd;
  if (projected > ledger.budget_usd) {
    return `Gasto previsto de ${projected.toFixed(4)} USD, por encima del presupuesto de ${ledger.budget_usd} USD.`;
  }
  return null;
}

export function reserveAttempt(ledger: BudgetLedger, ticket: string, reserveUsd: number, now: Date): BudgetAttempt {
  const attempt = { ticket, cost_usd: reserveUsd, settled: false, started_at: now.toISOString() };
  ledger.attempts.push(attempt);
  return attempt;
}

export function settleAttempt(attempt: BudgetAttempt, actualUsd: number) {
  attempt.cost_usd = actualUsd;
  attempt.settled = true;
}
