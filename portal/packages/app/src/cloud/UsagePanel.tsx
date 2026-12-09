import { useEffect, useState } from 'react';
import { Alert } from '@material-ui/lab';
import {
  Box,
  Button,
  Card,
  CardContent,
  LinearProgress,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@material-ui/core';

type Api = (path: string, init?: RequestInit) => Promise<any>;
const number = (value: string | null | undefined, divisor = 1) =>
  value == null ? 'Unavailable' : (Number(value) / divisor).toFixed(3);
const credits = (value: string) => {
  const amount = BigInt(value);
  return `${amount / 1000000000n}.${(amount % 1000000000n)
    .toString()
    .padStart(9, '0')}`;
};
export default function UsagePanel({
  api,
  administrator,
  limits,
  capacityOnly = false,
}: {
  api: Api;
  administrator: boolean;
  capacityOnly?: boolean;
  limits: { cpuMillicores: number; memoryMiB: number; storageGiB: number };
}) {
  const [usage, setUsage] = useState<any>();
  const [bill, setBill] = useState<any>();
  const [capacity, setCapacity] = useState<any>();
  const [tenantBill, setTenantBill] = useState<any>();
  const [error, setError] = useState<string>();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  useEffect(() => {
    setTenantBill(undefined);
    let active = true;
    const load = async () => {
      try {
        const [nextUsage, nextBill, nextCapacity] = await Promise.all([
          capacityOnly ? Promise.resolve(undefined) : api('/usage'),
          capacityOnly
            ? Promise.resolve(undefined)
            : api(`/billing?month=${encodeURIComponent(month)}`),
          administrator ? api('/admin/capacity') : Promise.resolve(undefined),
        ]);
        if (active) {
          setUsage(nextUsage);
          setBill(nextBill);
          setCapacity(nextCapacity);
          setError(undefined);
        }
      } catch (e) {
        if (active)
          setError(e instanceof Error ? e.message : 'Usage unavailable');
      }
    };
    load();
    const timer = setInterval(load, 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, administrator, month, capacityOnly]);
  return (
    <Box mt={4}>
      <Typography variant="h5">
        {capacityOnly ? 'Platform capacity' : 'Usage and simulated billing'}
      </Typography>
      {error && (
        <Alert severity="warning">
          {error}. Previously displayed data may be stale.
        </Alert>
      )}
      <Box hidden={capacityOnly}>
        <Typography>
          CPU and memory are sampled measurements, including your environment
          control plane. Storage is allocated persistent capacity. These are
          demonstration estimates with no real charges.
        </Typography>
        <Card>
          <CardContent>
            <Typography variant="h6">Environment usage</Typography>
            {!usage?.samples.length && (
              <Typography>
                No measurements yet. Unavailable intervals are not billed.
              </Typography>
            )}
            {usage?.samples.map((sample: any) => (
              <Box key={sample.environmentId} my={2}>
                <Typography>Environment {sample.environmentId}</Typography>
                <Typography>
                  {sample.stale ? 'Stale measurement' : 'Measured'} ·{' '}
                  {new Date(sample.sampledAt).toLocaleString()}
                </Typography>
                <Typography>
                  {number(sample.cpuNanoCores, 1e9)} CPU cores ·{' '}
                  {number(sample.memoryBytes, 1073741824)} GiB memory ·{' '}
                  {number(sample.allocatedStorageBytes, 1073741824)} GiB
                  allocated storage
                </Typography>
                {[
                  {
                    label: 'CPU usage',
                    value:
                      sample.cpuNanoCores == null
                        ? undefined
                        : Number(sample.cpuNanoCores) / 1e9,
                    limit: limits.cpuMillicores / 1000,
                    unit: 'cores',
                  },
                  {
                    label: 'Memory usage',
                    value:
                      sample.memoryBytes == null
                        ? undefined
                        : Number(sample.memoryBytes) / 1073741824,
                    limit: limits.memoryMiB / 1024,
                    unit: 'GiB',
                  },
                  {
                    label: 'Storage allocation',
                    value:
                      sample.allocatedStorageBytes == null
                        ? undefined
                        : Number(sample.allocatedStorageBytes) / 1073741824,
                    limit: limits.storageGiB,
                    unit: 'GiB',
                  },
                ].map(metric => (
                  <Box key={metric.label} my={2}>
                    <Typography>
                      {metric.label}:{' '}
                      {metric.value === undefined
                        ? 'Unavailable'
                        : metric.value.toFixed(3)}{' '}
                      / {metric.limit} {metric.unit} environment budget
                    </Typography>
                    {metric.value !== undefined &&
                      Number.isFinite(metric.value) &&
                      metric.limit > 0 && (
                        <LinearProgress
                          variant="determinate"
                          value={Math.max(
                            0,
                            Math.min(100, (metric.value / metric.limit) * 100),
                          )}
                          aria-label={`${metric.label} as percentage of environment budget`}
                          aria-valuetext={`${(
                            (metric.value / metric.limit) *
                            100
                          ).toFixed(1)} percent${
                            sample.stale ? ', stale measurement' : ''
                          }`}
                        />
                      )}
                  </Box>
                ))}
                <Typography>
                  Container requests:{' '}
                  {number(sample.details.requestedCpuNano, 1e9)} CPU cores ·{' '}
                  {number(sample.details.requestedMemoryBytes, 1073741824)} GiB
                  memory · {sample.details.podCount} pods
                </Typography>
              </Box>
            ))}
          </CardContent>
        </Card>
        <Box my={2}>
          <Card>
            <CardContent>
              <TextField
                id="cloud-billing-month"
                label="Billing month (UTC)"
                type="month"
                value={month}
                onChange={event => {
                  if (/^20\d\d-(0[1-9]|1[0-2])$/.test(event.target.value))
                    setMonth(event.target.value);
                }}
                InputLabelProps={{ shrink: true }}
              />
              {bill && (
                <>
                  <Typography variant="h6">
                    {credits(bill.totalNanoCredits)} DEMO credits
                  </Typography>
                  <Typography>{bill.method}</Typography>
                  <Typography>
                    Current demo rate {bill.currentRate.version}:{' '}
                    {credits(bill.currentRate.cpu.nanoCredits)} / core-hour ·{' '}
                    {credits(bill.currentRate.memory.nanoCredits)} / GiB-hour ·{' '}
                    {credits(bill.currentRate.storage.nanoCredits)} /
                    allocated-GiB-hour
                  </Typography>
                  <Table size="small" aria-label="Simulated billing breakdown">
                    <TableHead>
                      <TableRow>
                        <TableCell>Rate version</TableCell>
                        <TableCell>CPU</TableCell>
                        <TableCell>Memory</TableCell>
                        <TableCell>Allocated storage</TableCell>
                        <TableCell>Environment coverage</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {bill.lines.map((line: any) => (
                        <TableRow key={line.rate_version}>
                          <TableCell>{line.rate_version}</TableCell>
                          <TableCell>{credits(line.cpuNanoCredits)}</TableCell>
                          <TableCell>
                            {credits(line.memoryNanoCredits)}
                          </TableCell>
                          <TableCell>
                            {credits(line.storageNanoCredits)}
                          </TableCell>
                          <TableCell>
                            {number(line.environmentCoverageMs, 60000)}{' '}
                            environment-minutes
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  {bill.rates.map((rate: any) => (
                    <Typography key={rate.version}>
                      Recorded rate {rate.version}:{' '}
                      {credits(rate.card.cpu.nanoCredits)} / core-hour ·{' '}
                      {credits(rate.card.memory.nanoCredits)} / GiB-hour ·{' '}
                      {credits(rate.card.storage.nanoCredits)} /
                      allocated-GiB-hour
                    </Typography>
                  ))}
                  {!bill.lines.length && (
                    <Typography>
                      No billable measured intervals in this month.
                    </Typography>
                  )}
                  <Typography>
                    Not metered yet: {bill.unmetered.join(', ')}. Historical
                    estimates use their recorded rate version. A new rate never
                    rewrites past records.
                  </Typography>
                </>
              )}
            </CardContent>
          </Card>
        </Box>
      </Box>
      {administrator && capacityOnly && (
        <Card>
          <CardContent>
            <Typography variant="h6">Administrator capacity</Typography>
            <Typography>
              Physical nodes and active tenant environments. Measurements
              refresh every minute.
            </Typography>
            {capacity && (
              <Typography>
                {capacity.nodes.filter((node: any) => node.ready).length} /{' '}
                {capacity.nodes.length} nodes Ready ·{' '}
                {capacity.environments.length} active environments ·{' '}
                {
                  new Set(
                    capacity.environments.map(
                      (environment: any) => environment.tenant_ref,
                    ),
                  ).size
                }{' '}
                tenants with environments
              </Typography>
            )}
            <Box my={2}>
              <TextField
                id="cloud-admin-billing-month"
                label="Tenant billing month (UTC)"
                type="month"
                value={month}
                InputLabelProps={{ shrink: true }}
                onChange={event => {
                  if (/^20\d\d-(0[1-9]|1[0-2])$/.test(event.target.value))
                    setMonth(event.target.value);
                }}
              />
            </Box>
            {!capacity && (
              <Typography>Waiting for capacity measurements.</Typography>
            )}
            {capacity?.nodes.map((node: any) => (
              <Box key={node.name} my={2}>
                <Typography>
                  {node.name} · {node.ready ? 'Ready' : 'Not Ready'}
                </Typography>
                <Typography>
                  CPU cores: measured {number(node.cpuNanoCores, 1e9)} ·
                  requested {number(node.requestedCpuNano, 1e9)} · allocatable{' '}
                  {number(node.allocatableCpuNano, 1e9)}
                </Typography>
                <Typography>
                  Memory GiB: measured {number(node.memoryBytes, 1073741824)} ·
                  requested {number(node.requestedMemoryBytes, 1073741824)} ·
                  allocatable {number(node.allocatableMemoryBytes, 1073741824)}
                </Typography>
                {[
                  {
                    label: 'CPU usage',
                    value: node.cpuNanoCores,
                    limit: node.allocatableCpuNano,
                  },
                  {
                    label: 'CPU requests',
                    value: node.requestedCpuNano,
                    limit: node.allocatableCpuNano,
                  },
                  {
                    label: 'Memory usage',
                    value: node.memoryBytes,
                    limit: node.allocatableMemoryBytes,
                  },
                  {
                    label: 'Memory requests',
                    value: node.requestedMemoryBytes,
                    limit: node.allocatableMemoryBytes,
                  },
                ].map(metric => (
                  <Box key={metric.label} my={1}>
                    <Typography variant="body2">
                      {metric.label}:{' '}
                      {metric.value == null
                        ? 'Unavailable'
                        : `${(
                            (Number(metric.value) / Number(metric.limit)) *
                            100
                          ).toFixed(1)}% of allocatable`}
                    </Typography>
                    {metric.value != null && Number(metric.limit) > 0 && (
                      <LinearProgress
                        variant="determinate"
                        color={
                          metric.label.endsWith('requests')
                            ? 'secondary'
                            : 'primary'
                        }
                        value={Math.max(
                          0,
                          Math.min(
                            100,
                            (Number(metric.value) / Number(metric.limit)) * 100,
                          ),
                        )}
                        aria-label={`${node.name} ${metric.label}`}
                        aria-valuetext={`${(
                          (Number(metric.value) / Number(metric.limit)) *
                          100
                        ).toFixed(1)} percent of allocatable`}
                      />
                    )}
                  </Box>
                ))}
                <Typography>
                  Measured at {node.measuredAt ?? 'Unavailable'}
                </Typography>
              </Box>
            ))}
            <Typography variant="h6">Tenant attribution</Typography>
            {tenantBill && (
              <Typography>
                Tenant bill for {tenantBill.name}, {tenantBill.month}:{' '}
                {credits(tenantBill.bill.totalNanoCredits)} DEMO credits (all
                tenant environments)
              </Typography>
            )}
            {capacity?.environments.map((environment: any) => (
              <Box key={environment.id} my={2}>
                <Typography>
                  {environment.name} · {environment.phase}
                </Typography>
                <Typography>{environment.tenant_ref}</Typography>
                <Button
                  onClick={async () => {
                    try {
                      const bill = await api(
                        `/admin/environments/${
                          environment.id
                        }/billing?month=${encodeURIComponent(month)}`,
                      );
                      setTenantBill({ name: environment.name, bill, month });
                    } catch (e) {
                      setError(
                        e instanceof Error
                          ? e.message
                          : 'Tenant bill unavailable',
                      );
                    }
                  }}
                >
                  View tenant bill
                </Button>
                <Typography>
                  {environment.usage
                    ? `${number(
                        environment.usage.cpu_nano,
                        1e9,
                      )} CPU cores · ${number(
                        environment.usage.memory_bytes,
                        1073741824,
                      )} GiB · sampled ${new Date(
                        environment.usage.sampled_at,
                      ).toLocaleString()}`
                    : 'No measurements'}
                </Typography>
              </Box>
            ))}
          </CardContent>
        </Card>
      )}
    </Box>
  );
}
