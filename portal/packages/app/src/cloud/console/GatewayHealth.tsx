import { PlatformHealth, CertificateObservation } from './types';
import { Badge, Panel } from './ui';
import { date } from './model';

export function GatewayHealth({
  gateway,
}: {
  gateway: PlatformHealth['gateway'];
}) {
  const certificates: [string, CertificateObservation | null][] = gateway
    ? [
        ['Gateway', gateway.certificate],
        ['Trusted root', gateway.root],
      ]
    : [];
  return (
    <Panel
      title="Gateway & certificates"
      subtitle="Verified HTTPS handshake and portal readiness from inside the cluster. Household-device reachability and external outage detection remain separate."
    >
      <div className="hc-pad hc-stack">
        {!gateway ? (
          <p>No gateway observation yet.</p>
        ) : (
          <>
            <div className="hc-row hc-between">
              <strong>{gateway.origin}</strong>
              <Badge value={gateway.state} />
            </div>
            <p>
              Observed {date(gateway.checkedAt)} · {gateway.latencyMs} ms · HTTP{' '}
              {gateway.statusCode ?? 'unavailable'}
            </p>
            {!gateway.certificate && (
              <p>
                Gateway certificate could not be verified. Trust, hostname,
                expiry or connectivity may need attention.
              </p>
            )}
            <div className="hc-tablewrap">
              <table aria-label="Gateway certificates">
                <thead>
                  <tr>
                    <th>Certificate</th>
                    <th>Expires</th>
                    <th>Remaining</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {certificates.map(
                    ([name, value]) =>
                      value && (
                        <tr key={name}>
                          <td>
                            {name}
                            <small className="hc-wrap">
                              SHA-256 {value.fingerprint}
                            </small>
                          </td>
                          <td>{date(value.expiresAt)}</td>
                          <td>{value.daysRemaining} days</td>
                          <td>
                            <Badge
                              value={
                                value.daysRemaining < 0
                                  ? 'Expired'
                                  : value.daysRemaining <= 30
                                  ? 'Expiring'
                                  : 'Valid'
                              }
                            />
                          </td>
                        </tr>
                      ),
                  )}
                </tbody>
              </table>
            </div>
            <p>
              Expiry alerts appear after three minutes of sustained
              observations. This does not prove backup freshness or every
              platform application's readiness.
            </p>
          </>
        )}
      </div>
    </Panel>
  );
}
