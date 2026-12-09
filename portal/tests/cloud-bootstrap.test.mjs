import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { bootstrapPage } = await import(
  '../packages/backend/src/cloud/bootstrap.ts'
);
const cert = readFileSync(
  new URL(
    '../../environments/homelab/pki/toy-cloud-root-ca.crt',
    import.meta.url,
  ),
  'utf8',
);
test('bootstrap distributes only a public CA and directs credentials to canonical HTTPS', () => {
  const page = bootstrapPage('https://192.0.2.10:30443', cert);
  assert(page.includes('0B:78:CB:71:F5:C4:E2:37'));
  assert(
    page.includes(
      'https://192.0.2.10:30443/auth/if/flow/homelab-cloud-enrollment/',
    ),
  );
  assert(!/<form|<input|<script/i.test(page));
  assert.throws(() => bootstrapPage('http://192.0.2.10', cert));
  assert.throws(() =>
    bootstrapPage('https://192.0.2.10', cert + 'PRIVATE KEY'),
  );
});
