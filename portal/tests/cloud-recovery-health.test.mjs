import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { recoveryObservation } = await import(
  '../packages/backend/src/cloud/recovery-health.ts'
);
const now = Date.parse('2026-10-26T20:00:00Z');
test('recovery evidence distinguishes missing, stale, current and impossible timestamps', () => {
  assert.equal(recoveryObservation(null, now).backupState, 'Unknown');
  const obj = {
    data: {
      evidenceVersion: '1',
      capturedAt: '2026-10-26T10:00:00Z',
      sqlRestoredAt: '2026-10-26T11:00:00Z',
      password: 'never expose',
    },
  };
  const good = recoveryObservation(obj, now);
  assert.equal(good.backupState, 'Ready');
  assert.equal(good.restoreState, 'Ready');
  assert(!JSON.stringify(good).includes('never expose'));
  assert.equal(
    recoveryObservation(obj, now + 2 * 86400000).backupState,
    'Stale',
  );
  assert.equal(
    recoveryObservation(obj, now + 8 * 86400000).restoreState,
    'Stale',
  );
  obj.data.sqlRestoredAt = '2026-10-25T11:00:00Z';
  assert.equal(recoveryObservation(obj, now).restoreState, 'Unknown');
  obj.data.capturedAt = '2027-01-01T00:00:00Z';
  assert.equal(recoveryObservation(obj, now).backupState, 'Unknown');
});
