import { X509Certificate } from 'node:crypto';
export function bootstrapPage(origin: string, certificate: string) {
  const url = new URL(origin);
  if (
    url.protocol !== 'https:' ||
    url.pathname !== '/' ||
    url.username ||
    url.password ||
    certificate.includes('PRIVATE KEY')
  )
    throw new Error('Expected canonical HTTPS origin and public certificate');
  const fingerprint = new X509Certificate(certificate).fingerprint256;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Join Griffin</title><style>
 :root{color-scheme:light dark;font-family:system-ui,sans-serif;line-height:1.6;background:#1d1916;color:#f4ebe2}*{box-sizing:border-box}body{margin:0;padding:clamp(20px,5vw,64px)}main{max-width:780px;margin:auto}h1{font-size:clamp(32px,6vw,52px);line-height:1.1}section{padding:24px;margin:20px 0;background:#28231f;border:1px solid #40372f;border-radius:18px}a{color:#d0ad91}a.button{display:inline-block;padding:12px 18px;border-radius:10px;background:#d0ad91;color:#211a15;text-decoration:none;font-weight:650}code,pre{overflow-wrap:anywhere;white-space:pre-wrap;font-size:12px}.muted{color:#bcae9f}li{margin:8px 0}</style></head><body><main><p class="muted">GRIFFIN · YOUR OWN LITTLE CLOUD</p><h1>Make room for your next idea.</h1><p>Join from household Wi-Fi. Your browser and an account are enough; no physical-cluster files are needed.</p>
 <section><h2>1. Trust the household certificate</h2><p>This HTTP page distributes a public certificate only. Never enter a password here. Before trusting it, confirm its SHA-256 fingerprint with your platform owner through a separate trusted channel.</p><p><a class="button" href="/bootstrap/ca.crt">Download root CA</a></p><pre>${fingerprint}</pre><p>On Linux, verify the downloaded file:</p><pre>openssl x509 -in griffin-root-ca.crt -noout -fingerprint -sha256</pre><p>In Firefox: Settings → Privacy &amp; Security → Certificates → View Certificates → Authorities → Import. Select this file and allow it to identify websites. In Chromium, search Settings for certificates and import it under trusted authorities.</p><p class="muted">Import the public CA only. No private key or client certificate is required.</p></section>
 <section><h2>2. Create your account</h2><p>Once the browser trusts the certificate, open the secure registration page. Choose your own username and password; never send the password to an operator.</p><a class="button" href="${url.origin}/auth/if/flow/homelab-cloud-enrollment/">Create account over HTTPS</a><p>Already registered? <a href="${url.origin}/cloud">Sign in to Griffin</a>.</p></section>
 <section><h2>3. Deploy your first application</h2><ol><li>Open Environments and create one. Wait for Ready.</li><li>Open Service library or Resources. Deploy your container image and its listening port, or follow the Deployment guide.</li><li>Open its HTTPS endpoint. Your projects also supports manifests, Helm and Git.</li></ol><p>Start with a non-root image listening on port 8080. Quotas and ownership are shown in the console. The platform has simulated billing, not real charges.</p><p>If you forget your password, ask your household platform administrator for account recovery through Authentik. Email recovery is not configured.</p></section></main></body></html>`;
}
