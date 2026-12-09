import { isIP } from 'node:net';
import { CloudError, resourceId } from './model';
export type FirewallRule = {
  resourceId: string;
  kind: 'application' | 'service' | 'vm';
  direction: 'inbound' | 'outbound';
  protocol: 'TCP' | 'UDP';
  port: number;
  peer: 'any' | 'internet' | 'gateway' | 'cidr';
  cidr?: string;
};
export function firewallRules(
  input: unknown,
  virtualMachine = false,
): FirewallRule[] {
  if (!Array.isArray(input) || input.length > 16)
    throw new CloudError(400, 'Use up to 16 firewall restrictions');
  return input.map(r => {
    if (
      !r ||
      typeof r !== 'object' ||
      Object.keys(r).some(
        k =>
          ![
            'resourceId',
            'kind',
            'direction',
            'protocol',
            'port',
            'peer',
            'cidr',
          ].includes(k),
      ) ||
      !(virtualMachine
        ? r.kind === 'vm'
        : ['application', 'service'].includes(r.kind)) ||
      !['inbound', 'outbound'].includes(r.direction) ||
      !['TCP', 'UDP'].includes(r.protocol) ||
      !Number.isInteger(r.port) ||
      r.port < 1 ||
      r.port > 65535 ||
      !['any', 'internet', 'gateway', 'cidr'].includes(r.peer) ||
      (r.peer === 'gateway' && (r.direction !== 'inbound' || r.kind === 'vm'))
    )
      throw new CloudError(
        400,
        'Choose an owned resource, direction, TCP/UDP port and supported network peer',
      );
    resourceId(r.resourceId);
    if (r.peer === 'cidr') {
      if (
        typeof r.cidr !== 'string' ||
        !/^\d+\.\d+\.\d+\.\d+\/(?:[0-9]|[12][0-9]|3[0-2])$/.test(r.cidr) ||
        isIP(r.cidr.split('/')[0]) !== 4
      )
        throw new CloudError(
          400,
          'Supply an IPv4 network in CIDR notation, for example 203.0.113.0/24',
        );
      const [ip, bits] = r.cidr.split('/');
      const numeric = ip
        .split('.')
        .reduce((n: number, part: string) => (n * 256 + Number(part)) >>> 0, 0);
      const mask =
        Number(bits) === 0 ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0;
      if ((numeric & mask) >>> 0 !== numeric)
        throw new CloudError(
          400,
          'Use the network address for the supplied CIDR prefix',
        );
    } else if (r.cidr !== undefined)
      throw new CloudError(
        400,
        'CIDR is supported only for an IP network peer',
      );
    return {
      resourceId: r.resourceId,
      kind: r.kind,
      direction: r.direction,
      protocol: r.protocol,
      port: r.port,
      peer: r.peer,
      ...(r.peer === 'cidr' ? { cidr: r.cidr } : {}),
    };
  });
}
export function firewallSpec(rule: FirewallRule) {
  const from = rule.direction === 'inbound';
  const peer =
    rule.peer === 'cidr'
      ? { [from ? 'fromCIDR' : 'toCIDR']: [rule.cidr] }
      : rule.peer === 'gateway'
      ? {
          fromEndpoints: [
            { matchLabels: { 'k8s:io.kubernetes.pod.namespace': 'traefik' } },
          ],
        }
      : {
          [from ? 'fromEntities' : 'toEntities']: [
            rule.peer === 'internet' ? 'world' : 'all',
          ],
        };
  const labels =
    rule.kind === 'vm'
      ? { 'k8s:griffin.io/vm-id': rule.resourceId }
      : {
          'k8s:io.cilium.k8s.policy.serviceaccount': 'environment-workload',
          [`k8s:homelab-cloud/${
            rule.kind === 'service' ? 'service' : 'application'
          }-id`]: rule.resourceId,
        };
  return {
    endpointSelector: { matchLabels: labels },
    enableDefaultDeny: { ingress: false, egress: false },
    [from ? 'ingressDeny' : 'egressDeny']: [
      {
        ...peer,
        toPorts: [
          { ports: [{ port: String(rule.port), protocol: rule.protocol }] },
        ],
      },
    ],
  };
}
