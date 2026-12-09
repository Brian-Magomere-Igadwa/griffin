import { useCallback, useEffect, useRef, useState } from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/frontend-plugin-api';
import { CloudApi, PollState } from './types';
import { CloudError, readCloudResponse } from './response';
export { CloudError } from './response';
export function useCloudApi(): CloudApi {
  const discovery = useApi(discoveryApiRef);
  const fetchApi = useApi(fetchApiRef);
  return useCallback(
    async <T>(path: string, init?: RequestInit): Promise<T> => {
      const base = await discovery.getBaseUrl('cloud');
      const response = await fetchApi.fetch(`${base}${path}`, init);
      return readCloudResponse<T>(response, init);
    },
    [discovery, fetchApi],
  );
}
export function usePoll<T>(
  load: (signal: AbortSignal) => Promise<T>,
  enabled = true,
  interval = 15000,
): PollState<T> {
  const [state, setState] = useState<Omit<PollState<T>, 'refresh'>>({
    loading: enabled,
  });
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    if (!enabled) {
      setState({ loading: false });
      return undefined;
    }
    let active = true;
    let busy = false;
    const controller = new AbortController();
    setState({ loading: true });
    const run = async () => {
      if (busy || !active) return;
      busy = true;
      try {
        const data = await load(controller.signal);
        if (active)
          setState({ data, updated: new Date().toISOString(), loading: false });
      } catch (error) {
        if (active && !controller.signal.aborted) {
          const forbidden =
            error instanceof CloudError && [401, 403].includes(error.status);
          setState(previous => ({
            ...previous,
            ...(forbidden ? { data: undefined } : {}),
            loading: false,
            error:
              error instanceof Error
                ? error.message
                : 'Data could not be loaded.',
          }));
        }
      } finally {
        busy = false;
      }
    };
    run();
    const timer = window.setInterval(() => {
      if (!document.hidden) run();
    }, interval);
    const visible = () => {
      if (!document.hidden) run();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load, enabled, interval, revision]);
  return { ...state, refresh };
}
export function useMutation(api: CloudApi, after: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const lock = useRef(false);
  const keys = useRef(new Map<string, string>());
  const mutate = async (
    path: string,
    method: string,
    body?: unknown,
  ): Promise<boolean> => {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    const signature = JSON.stringify({ path, method, body });
    if (!keys.current.has(signature))
      keys.current.set(signature, crypto.randomUUID());
    try {
      await api(path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': keys.current.get(signature)!,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      keys.current.delete(signature);
      after();
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'The operation could not be submitted.',
      );
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return { mutate, busy, error, clearError: () => setError(undefined) };
}
