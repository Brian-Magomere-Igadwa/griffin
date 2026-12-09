import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
const { bootstrapPage } = await import(
  '../packages/backend/src/cloud/bootstrap.ts'
);
// A disposable test identity; never reuse a real deployment's certificate.
const directory = mkdtempSync(join(tmpdir(), 'griffin-bootstrap-test-'));
let cert;
try {
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=griffin-test-only', '-keyout', join(directory, 'key.pem'),
    '-out', join(directory, 'certificate.pem'),
  ], { stdio: 'ignore' });
  cert = readFileSync(join(directory, 'certificate.pem'), 'utf8');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
test('bootstrap distributes only a public CA and directs credentials to canonical HTTPS', () => {
  const page = bootstrapPage('https://192.0.2.10:30443', cert);
  assert(page.includes(new X509Certificate(cert).fingerprint256));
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
