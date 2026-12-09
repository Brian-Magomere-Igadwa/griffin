import { useEffect, useState } from 'react';
import { Alert } from '@material-ui/lab';
import {
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  TextField,
  Typography,
} from '@material-ui/core';

type Api = (path: string, init?: RequestInit) => Promise<any>;
type Resource = { id: string; name: string; kind: string; phase: string };
type Health = {
  checkedAt: string;
  state: string;
  scope: string;
  pods: {
    name: string;
    ready: boolean;
    phase: string;
    terminating: boolean;
    containers: {
      name: string;
      ready: boolean;
      restarts: number;
      reason?: string;
      previousReason?: string;
    }[];
  }[];
};

export default function ResourceDetails({
  resource,
  api,
  close,
}: {
  resource: Resource;
  api: Api;
  close: () => void;
}) {
  const [health, setHealth] = useState<Health>();
  const [healthError, setHealthError] = useState<string>();
  const [pod, setPod] = useState('');
  const [previous, setPrevious] = useState(false);
  const [logs, setLogs] = useState<{ text: string; checkedAt: string }>();
  const [logError, setLogError] = useState<string>();
  const [request, setRequest] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let active = true;
    let running = false;
    const load = async () => {
      if (running) return;
      running = true;
      try {
        const next = await api(`/resources/${resource.id}/health`);
        if (active) {
          setHealth(next);
          setHealthError(undefined);
        }
      } catch (error) {
        if (active)
          setHealthError(
            error instanceof Error ? error.message : 'Health unavailable',
          );
      } finally {
        running = false;
      }
    };
    load();
    const timer = setInterval(load, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, resource.id]);
  useEffect(() => {
    if (!health?.pods.some(item => item.name === pod))
      setPod(health?.pods[0]?.name ?? '');
  }, [health, pod]);
  useEffect(() => {
    let active = true;
    setLogs(undefined);
    setLogError(undefined);
    if (!pod) {
      setLoading(false);
      return () => {
        active = false;
      };
    }
    setLoading(true);
    api(
      `/resources/${resource.id}/logs?pod=${encodeURIComponent(
        pod,
      )}&previous=${previous}`,
    )
      .then(value => {
        if (active) setLogs(value);
      })
      .catch(error => {
        if (active)
          setLogError(
            error instanceof Error ? error.message : 'Logs unavailable',
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, resource.id, pod, previous, request]);
  return (
    <Dialog
      open
      onClose={close}
      fullWidth
      maxWidth="md"
      aria-labelledby="resource-details-title"
    >
      <DialogTitle id="resource-details-title">
        {resource.name}: health and logs
      </DialogTitle>
      <DialogContent>
        <Typography>
          Provisioning operation: {resource.phase}. Live readiness below is
          observed separately.
        </Typography>
        {healthError && (
          <Alert severity="warning">
            {healthError}. Any previous observation below may be stale.
          </Alert>
        )}
        {!health && !healthError && (
          <Typography role="status">Checking live readiness…</Typography>
        )}
        {health && (
          <Box my={2}>
            <Chip
              label={`Live: ${health.state}`}
              color={
                ['Healthy', 'Reachable'].includes(health.state)
                  ? 'primary'
                  : 'default'
              }
            />
            <Typography>{health.scope}</Typography>
            <Typography variant="caption">
              Observed {new Date(health.checkedAt).toLocaleString()}; refreshes
              every 10 seconds while open.
            </Typography>
            {health.pods.map(item => (
              <Box key={item.name} mt={1}>
                <Typography>
                  {item.name}:{' '}
                  {item.terminating
                    ? 'Terminating'
                    : item.ready
                    ? 'Ready'
                    : item.phase}
                </Typography>
                {item.containers.map(container => (
                  <Typography key={container.name} variant="body2">
                    {container.name}: {container.restarts} restarts
                    {container.reason ? ` · ${container.reason}` : ''}
                    {container.previousReason
                      ? ` · previous: ${container.previousReason}`
                      : ''}
                  </Typography>
                ))}
              </Box>
            ))}
          </Box>
        )}
        {resource.kind !== 'environment' && (
          <Box mt={3}>
            <Typography variant="h6">Recent workload logs</Typography>
            <Typography variant="body2">
              Up to 200 lines and 32 KiB from the past hour. Logs may contain
              your application's sensitive data; share carefully. This is not
              archived log storage.
            </Typography>
            <TextField
              id="diagnostics-workload-pod"
              select
              label="Workload Pod"
              value={pod}
              onChange={event => setPod(event.target.value)}
              fullWidth
              margin="normal"
              disabled={!health?.pods.length}
            >
              {!health?.pods.length && (
                <MenuItem value="">No observed Pods</MenuItem>
              )}
              {health?.pods.map(item => (
                <MenuItem key={item.name} value={item.name}>
                  {item.name}
                </MenuItem>
              ))}
            </TextField>
            <FormControlLabel
              control={
                <Checkbox
                  checked={previous}
                  onChange={event => setPrevious(event.target.checked)}
                />
              }
              label="Previous container instance"
            />
            <Button
              disabled={!pod || loading}
              onClick={() => setRequest(value => value + 1)}
            >
              Refresh logs
            </Button>
            {loading && <Typography role="status">Loading logs…</Typography>}
            {logError && <Alert severity="warning">{logError}</Alert>}
            {logs && (
              <Box mt={1}>
                <Typography variant="caption">
                  Fetched {new Date(logs.checkedAt).toLocaleString()}
                </Typography>
                <Box
                  component="pre"
                  aria-label="Workload logs"
                  p={2}
                  style={{
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    maxHeight: 360,
                    overflow: 'auto',
                    background: '#161b22',
                    color: '#e6edf3',
                  }}
                >
                  {logs.text || 'No log lines in this window.'}
                </Box>
              </Box>
            )}
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
