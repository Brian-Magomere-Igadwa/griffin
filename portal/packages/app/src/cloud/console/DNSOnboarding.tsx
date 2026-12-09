import { useRef, useEffect, useState } from 'react';
import { Button, Notice } from './ui';
const probeURL = 'https://cloud.homelab.infra/android-chrome-192x192.png';
export function DNSOnboarding() {
  const [os, setOS] = useState(
    /Windows/i.test(navigator.userAgent)
      ? 'Windows'
      : /Macintosh/i.test(navigator.userAgent)
      ? 'macOS'
      : 'Linux',
  );
  const [phase, setPhase] = useState('Not checked'),
    [copied, setCopied] = useState(false);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (pending.current) clearTimeout(pending.current);
    },
    [],
  );
  const setup =
    os === 'macOS'
      ? 'networksetup -setdnsservers Wi-Fi 192.0.2.10 192.0.2.11'
      : os === 'Windows'
      ? 'Set-DnsClientServerAddress -InterfaceAlias "Wi-Fi" -ServerAddresses ("192.0.2.10","192.0.2.11")'
      : 'nmcli connection show --active\n# Replace HOUSEHOLD_WIFI with your household connection name.\nnmcli connection modify "HOUSEHOLD_WIFI" ipv4.dns "192.0.2.10 192.0.2.11" ipv4.ignore-auto-dns yes\nnmcli connection up "HOUSEHOLD_WIFI"';
  const undo =
    os === 'macOS'
      ? 'networksetup -setdnsservers Wi-Fi Empty'
      : os === 'Windows'
      ? 'Set-DnsClientServerAddress -InterfaceAlias "Wi-Fi" -ResetServerAddresses'
      : 'nmcli connection modify "HOUSEHOLD_WIFI" ipv4.dns "" ipv4.ignore-auto-dns no\nnmcli connection up "HOUSEHOLD_WIFI"';
  function check() {
    if (pending.current) clearTimeout(pending.current);
    setPhase('Checking');
    const image = new Image();
    const finish = (result: string) => {
      if (pending.current) clearTimeout(pending.current);
      pending.current = null;
      image.onload = null;
      image.onerror = null;
      setPhase(result);
    };
    image.onload = () => finish('Verified');
    image.onerror = () => finish('Could not verify');
    pending.current = setTimeout(() => finish('Could not verify'), 8000);
    image.src = `${probeURL}?check=${Date.now()}`;
  }
  return (
    <div className="hc-stack">
      <p>
        On household Wi-Fi, install the verified root CA from{' '}
        <a
          href="http://192.0.2.10:30080/bootstrap"
          target="_blank"
          rel="noopener noreferrer"
        >
          First connection
        </a>
        , then configure both household DNS servers. Verify the CA fingerprint
        with the platform owner before trusting it.
      </p>
      <label>
        Device operating system
        <select
          aria-label="Device operating system"
          value={os}
          onChange={e => {
            setOS(e.target.value);
            setCopied(false);
          }}
        >
          <option>Linux</option>
          <option>macOS</option>
          <option>Windows</option>
        </select>
      </label>
      <p>
        {os === 'Linux'
          ? 'With NetworkManager, edit the household connection’s IPv4 DNS settings or use these commands. Reconnecting briefly interrupts Wi-Fi.'
          : os === 'macOS'
          ? 'System Settings → Wi-Fi → Details → DNS, or use Terminal:'
          : 'Network settings → Wi-Fi adapter → DNS, or use PowerShell as administrator:'}
      </p>
      <pre className="hc-terminal">{setup}</pre>
      <Button
        onClick={() =>
          void navigator.clipboard
            .writeText(setup)
            .then(() => setCopied(true))
            .catch(() => setCopied(false))
        }
      >
        {copied ? 'Copied' : 'Copy setup commands'}
      </Button>
      <p className="hc-muted">
        Use your actual adapter/profile name. Administrative authorization may
        be required. Linux without NetworkManager: use your distribution’s DNS
        settings. Keep public DNS servers out of this household profile; mixing
        them can make private names fail intermittently.
      </p>
      <div className="hc-row">
        <Button primary disabled={phase === 'Checking'} onClick={check}>
          Check friendly names & HTTPS
        </Button>
        <span role="status">{phase}</span>
      </div>
      {phase === 'Verified' && (
        <Notice>
          This browser resolved the household name and loaded its image over
          trusted HTTPS. Now open your Ready application’s named endpoint to
          verify the application itself.
        </Notice>
      )}
      {phase === 'Could not verify' && (
        <Notice error>
          Check household Wi-Fi, the two DNS servers and root-CA trust. Browser
          Secure DNS/DoH or a VPN can bypass household DNS. This check cannot
          distinguish those causes.{' '}
          <a href={probeURL} target="_blank" rel="noopener noreferrer">
            Open the probe directly
          </a>{' '}
          to inspect the browser’s message.
        </Notice>
      )}
      <details>
        <summary>Restore automatic DNS</summary>
        <pre className="hc-terminal">{undo}</pre>
        <p>
          Use automatic DNS when taking the device to a different network.
          Reconnecting a Linux profile briefly interrupts its connection.
        </p>
      </details>
      <p>
        Application names end in <strong>apps.homelab.infra</strong> and serve
        at /. The console’s sign-in address remains its existing IP/port; DNS
        does not change your identity or grant access.
      </p>
    </div>
  );
}
