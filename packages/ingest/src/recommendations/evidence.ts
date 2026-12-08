import type { ScopedDb } from '@dripmetric/db';
import { buildMoneyAudit, type AuditLineKey, type Money } from '@dripmetric/engine';
import { loadAuditReadiness, loadMoneyAuditFacts } from '../audit/money-facts.js';

/**
 * The evidence a recommendation is written from (M18): the audit line as it stands,
 * copied when the recommendation is proposed so the client later sees what the
 * operator saw. Built on the server from the audit, never taken from a form, so it is
 * aggregate by construction: people counted, money totalled, never a person.
 */

/** The audit window a recommendation's evidence is taken from: the 30-day one (M16). */
export const EVIDENCE_WINDOW_DAYS = 30;

export interface RecommendationEvidence {
  [key: string]: unknown;
  windowDays: number;
  asOf: string;
  people: number;
  totals: Money[];
  formula: string | null;
  confidence: 'pattern' | 'few' | null;
  simulated: boolean;
}

export async function auditEvidence(
  db: ScopedDb,
  cause: AuditLineKey,
  now: Date,
): Promise<RecommendationEvidence> {
  const readiness = await loadAuditReadiness(db, now);
  const facts = await loadMoneyAuditFacts(db, readiness.asOf);
  const line = buildMoneyAudit(facts, EVIDENCE_WINDOW_DAYS).lines.find((l) => l.key === cause);
  return {
    windowDays: EVIDENCE_WINDOW_DAYS,
    asOf: readiness.asOf.toISOString().slice(0, 10),
    people: line?.people ?? 0,
    totals: line?.totals ?? [],
    formula: line?.formula ?? null,
    confidence: line?.confidence ?? null,
    simulated: readiness.simulated,
  };
}
