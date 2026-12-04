import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit & { signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError("Cannot reach the planning API. Is the backend running on port 8000?", 0);
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* keep status text */
    }
    throw new ApiError(`API ${res.status}: ${detail}`, res.status);
  }
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal }),
  post: <T>(path: string, body: unknown, signal?: AbortSignal) =>
    request<T>(path, { method: "POST", body: JSON.stringify(body), signal }),
};

export interface Resource<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  /** Key of the request whose response is currently shown. */
  key: string | null;
  run: (key: string, fn: (signal: AbortSignal) => Promise<T>) => void;
  retry: () => void;
}

/**
 * Latest-request-wins loader. Each call aborts the previous request and tags
 * the response with a sequence number, so a slow earlier response can never
 * overwrite the currently selected scenario.
 */
export function useLatest<T>(): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const seq = useRef(0);
  const ctrl = useRef<AbortController | null>(null);
  const last = useRef<{ key: string; fn: (s: AbortSignal) => Promise<T> } | null>(null);

  const run = useCallback((k: string, fn: (signal: AbortSignal) => Promise<T>) => {
    last.current = { key: k, fn };
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    fn(c.signal)
      .then((d) => {
        if (mine !== seq.current) return;
        setData(d);
        setKey(k);
        setLoading(false);
      })
      .catch((err: Error) => {
        if (mine !== seq.current || err.name === "AbortError") return;
        setError(err.message);
        setLoading(false);
      });
  }, []);

  const retry = useCallback(() => {
    if (last.current) run(last.current.key, last.current.fn);
  }, [run]);

  useEffect(() => () => ctrl.current?.abort(), []);

  return { data, loading, error, key, run, retry };
}
