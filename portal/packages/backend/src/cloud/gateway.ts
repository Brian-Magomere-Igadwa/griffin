import { X509Certificate } from 'node:crypto';
import { get } from 'node:https';
import type { TLSSocket } from 'node:tls';

export function certificateSummary(pem: string | Buffer, now = Date.now()) {
  const cert = new X509Certificate(pem);
  const expiresAt = new Date(cert.validTo).toISOString();
  const validFrom = new Date(cert.validFrom).toISOString();
  return {
    validFrom,
    expiresAt,
    daysRemaining: Math.floor((Date.parse(expiresAt) - now) / 86400000),
    fingerprint: cert.fingerprint256,
  };
}

// Only the configured canonical origin is probed. No URL, CA, headers or redirect
// destination comes from an API caller. Never send authentication credentials.
export async function probeGateway(origin: URL, ca: string) {
  if (
    origin.protocol !== 'https:' ||
    origin.pathname !== '/' ||
    origin.username ||
    origin.password
  )
    throw new Error('Expected a canonical HTTPS gateway origin');
  const checkedAt = new Date().toISOString();
  const root = certificateSummary(ca);
  const start = Date.now();
  return new Promise<{
    checkedAt: string;
    origin: string;
    state: 'Ready' | 'Degraded' | 'Unavailable';
    statusCode: number | null;
    latencyMs: number;
    root: ReturnType<typeof certificateSummary>;
    certificate: ReturnType<typeof certificateSummary> | null;
  }>(resolve => {
    let complete = false;
    const finish = (
      state: 'Ready' | 'Degraded' | 'Unavailable',
      statusCode: number | null,
      certificate: ReturnType<typeof certificateSummary> | null,
    ) => {
      if (complete) return;
      complete = true;
      clearTimeout(deadline);
      resolve({
        checkedAt,
        origin: origin.origin,
        state,
        statusCode,
        latencyMs: Date.now() - start,
        root,
        certificate,
      });
    };
    const req = get(
      new URL('/.backstage/health/v1/readiness', origin),
      {
        ca,
        rejectUnauthorized: true,
        agent: false,
      },
      response => {
        try {
          const peer = (response.socket as TLSSocket).getPeerCertificate();
          if (!peer.raw) throw new Error('No peer certificate');
          const certificate = certificateSummary(peer.raw);
          const state = response.statusCode === 200 ? 'Ready' : 'Degraded';
          finish(state, response.statusCode ?? null, certificate);
        } catch {
          finish('Unavailable', null, null);
        } finally {
          // Readiness status and TLS handshake are sufficient; do not buffer bodies.
          response.destroy();
        }
      },
    );
    const deadline = setTimeout(() => {
      finish('Unavailable', null, null);
      req.destroy();
    }, 5000);
    req.on('error', () => finish('Unavailable', null, null));
  });
}
