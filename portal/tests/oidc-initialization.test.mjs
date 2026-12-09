import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryOidcInitialization } from '../packages/backend/src/oidcInitialization.ts';

test('discovery recovers after a startup outage without restarting the backend', async () => {
  let clock = 0;
  let attempts = 0;
  const context = retryOidcInitialization(
    () => ({
      initializedPrompt: 'auto',
      promise:
        ++attempts === 1
          ? Promise.reject(new Error('503 Service Unavailable'))
          : Promise.resolve({ client: 'verified replacement' }),
    }),
    () => clock,
  );
  await assert.rejects(context.promise, /503/);
  clock = 4_999;
  await assert.rejects(context.promise, /503/);
  assert.equal(attempts, 1);
  clock = 5_000;
  assert.deepEqual(await context.promise, { client: 'verified replacement' });
  assert.equal(context.initializedPrompt, 'auto');
  assert.equal(attempts, 2);
});

test('concurrent requests share a single retry and successful discovery stays cached', async () => {
  let clock = 0;
  let attempts = 0;
  let finish;
  const context = retryOidcInitialization(
    () => ({
      promise:
        ++attempts === 1
          ? Promise.reject(new Error('provider unavailable'))
          : new Promise(resolve => {
              finish = resolve;
            }),
    }),
    () => clock,
  );
  await assert.rejects(context.promise);
  clock = 5_000;
  const requests = Array.from({ length: 64 }, () => context.promise);
  assert.equal(attempts, 2);
  assert.ok(requests.every(promise => promise === requests[0]));
  finish('verified');
  assert.deepEqual(await Promise.all(requests), Array(64).fill('verified'));
  clock = 60_000;
  assert.equal(await context.promise, 'verified');
  assert.equal(attempts, 2);
});

test('failed retries continue to deny authentication and retry only after cooldown', async () => {
  let clock = 0;
  let attempts = 0;
  const context = retryOidcInitialization(
    () => ({
      promise: Promise.reject(new Error(`failure ${++attempts}`)),
    }),
    () => clock,
  );
  await assert.rejects(context.promise, /failure 1/);
  clock = 5_000;
  await assert.rejects(context.promise, /failure 2/);
  await assert.rejects(context.promise, /failure 2/);
  assert.equal(attempts, 2);
  clock = 10_000;
  await assert.rejects(context.promise, /failure 3/);
});
