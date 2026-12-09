import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:https';
import { createServer as tcpServer } from 'node:net';
const { certificateSummary, probeGateway } = await import(
  '../packages/backend/src/cloud/gateway.ts'
);
const { alertFacts } = await import('../packages/backend/src/cloud/alerts.ts');

function certificate(directory, ip) {
  const config = join(directory, 'openssl.cnf');
  writeFileSync(
    config,
    `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=Gateway test\n[ext]\nsubjectAltName=IP:${ip}\nbasicConstraints=critical,CA:TRUE\n`,
    { mode: 0o600 },
  );
  const key = join(directory, 'key.pem'),
    cert = join(directory, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-config',
      config,
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

test('gateway verifies TLS identity/trust, reports failing HTTP without following redirects, and returns public certificate metadata only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-gateway-'));
  const credentials = certificate(dir, '127.0.0.1');
  let status = 200,
    requests = [];
  const server = createServer(credentials, (req, res) => {
    requests.push({
      path: req.url,
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
    });
    res.writeHead(status, { Location: '/must-not-follow' });
    res.end('ignored');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = new URL(`https://127.0.0.1:${server.address().port}`);
  try {
    const ready = await probeGateway(origin, credentials.cert.toString());
    assert.equal(ready.state, 'Ready');
    assert.equal(ready.statusCode, 200);
    assert.equal(ready.certificate.fingerprint, ready.root.fingerprint);
    assert(ready.root.daysRemaining >= 1 && ready.root.daysRemaining <= 2);
    const expired = certificateSummary(
      credentials.cert,
      Date.parse(ready.root.expiresAt) + 86400000,
    );
    assert.equal(expired.daysRemaining, -1);
    status = 503;
    assert.equal(
      (await probeGateway(origin, credentials.cert.toString())).state,
      'Degraded',
    );
    status = 302;
    assert.equal(
      (await probeGateway(origin, credentials.cert.toString())).statusCode,
      302,
    );
    assert.deepEqual(
      requests,
      Array.from({ length: 3 }, () => ({
        path: '/.backstage/health/v1/readiness',
        authorization: undefined,
        cookie: undefined,
      })),
    );
    const wrong = certificate(dir, '127.0.0.2');
    assert.equal(
      (await probeGateway(origin, wrong.cert.toString())).state,
      'Unavailable',
    );
    const mismatch = createServer(wrong, (_req, res) => res.end());
    await new Promise(resolve => mismatch.listen(0, '127.0.0.1', resolve));
    try {
      assert.equal(
        (
          await probeGateway(
            new URL(`https://127.0.0.1:${mismatch.address().port}`),
            wrong.cert.toString(),
          )
        ).state,
        'Unavailable',
      );
    } finally {
      await new Promise(resolve => mismatch.close(resolve));
    }
    assert(!JSON.stringify(ready).includes('PRIVATE KEY'));
    await assert.rejects(
      probeGateway(new URL('http://127.0.0.1/'), credentials.cert.toString()),
    );
    await assert.rejects(
      probeGateway(
        new URL('https://user:password@127.0.0.1/'),
        credentials.cert.toString(),
      ),
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true });
  }
});

test('a stalled TLS endpoint has a bounded deadline and cannot appear healthy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-gateway-timeout-'));
  const credentials = certificate(dir, '127.0.0.1');
  const sockets = new Set();
  const server = tcpServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const started = Date.now();
    const result = await probeGateway(
      new URL(`https://127.0.0.1:${server.address().port}`),
      credentials.cert.toString(),
    );
    assert.equal(result.state, 'Unavailable');
    assert.equal(result.certificate, null);
    assert(Date.now() - started < 8000);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true });
  }
});

test('gateway expiry and reachability alerts respect thresholds and missing peer metadata', () => {
  const good = value => ({ status: 'fulfilled', value });
  const capacity = { status: 'rejected' };
  const facts = gateway =>
    alertFacts(capacity, good({ components: [], gateway }));
  const healthy = {
    state: 'Ready',
    root: { daysRemaining: 60 },
    certificate: { daysRemaining: 31 },
  };
  assert(
    facts(healthy)
      .filter(f => f.key.startsWith('gateway/'))
      .every(f => !f.active),
  );
  healthy.certificate.daysRemaining = 30;
  assert(facts(healthy).find(f => f.key === 'gateway/leaf-expiry').active);
  healthy.certificate.daysRemaining = 7;
  assert.equal(
    facts(healthy).find(f => f.key === 'gateway/leaf-expiry').severity,
    'critical',
  );
  const unavailable = facts({
    state: 'Unavailable',
    root: { daysRemaining: -1 },
    certificate: null,
  });
  assert(unavailable.find(f => f.key === 'gateway/unavailable').active);
  assert(!unavailable.some(f => f.key === 'gateway/leaf-expiry'));
  assert.equal(
    unavailable.find(f => f.key === 'gateway/root-expiry').severity,
    'critical',
  );
});
