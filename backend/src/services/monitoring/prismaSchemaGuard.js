/**
 * Helper to detect Prisma missing-table / missing-column errors (P2021 / P2022)
 * so new Phase 3 services degrade transparently before an additive DB migration
 * is approved and applied on `stocksense_db`.
 */

export function isMissingSchemaError(err) {
  if (!err) return false;
  if (err.code === 'P2021' || err.code === 'P2022') return true;
  const msg = String(err.message || '');
  return msg.includes('does not exist in the current database');
}

export default { isMissingSchemaError };
