// This is operator-published evidence, not proof that every workload can recover.
export function recoveryObservation(object: any, now = Date.now()) {
  const data = object?.data ?? {};
  const timestamp = (value: unknown) => {
    if (typeof value !== 'string') return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms > 0 && ms <= now + 300_000
      ? new Date(ms).toISOString()
      : null;
  };
  const capturedAt =
    data.evidenceVersion === '1' ? timestamp(data.capturedAt) : null;
  const sqlRestoredAt = capturedAt ? timestamp(data.sqlRestoredAt) : null;
  const validRestore =
    capturedAt &&
    sqlRestoredAt &&
    Date.parse(sqlRestoredAt) >= Date.parse(capturedAt)
      ? sqlRestoredAt
      : null;
  const fresh = (value: string | null, days: number) =>
    value !== null && now - Date.parse(value) <= days * 86400000;
  return {
    available: true,
    capturedAt,
    sqlRestoredAt: validRestore,
    backupState: capturedAt
      ? fresh(capturedAt, 1)
        ? 'Ready'
        : 'Stale'
      : 'Unknown',
    restoreState: validRestore
      ? fresh(validRestore, 7)
        ? 'Ready'
        : 'Stale'
      : 'Unknown',
    scope:
      'Off-node platform bundle integrity and portal/identity SQL restore only; excludes full-node, Harbor and tenant-volume disaster recovery',
  };
}
