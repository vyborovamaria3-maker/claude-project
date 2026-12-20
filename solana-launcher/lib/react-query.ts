"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type QueryKey = readonly unknown[];
export type QueryStatus = "idle" | "pending" | "success" | "error";

export type UseQueryOptions<TData> = {
  queryKey: QueryKey;
  queryFn: () => Promise<TData>;
  initialData?: TData;
  staleTime?: number;
  // Preserve source freshness instead of treating a cached response as newly generated.
  getDataUpdatedAt?: (data: TData) => number;
  gcTime?: number;
  refetchOnMount?: boolean | "always";
  refetchOnWindowFocus?: boolean;
  retry?: number;
};

export type UseQueryResult<TData> = {
  data: TData | undefined;
  error: unknown | null;
  isPending: boolean;
  isFetching: boolean;
  status: QueryStatus;
  refetch: () => Promise<{ data: TData | undefined }>;
};

type QueryState<TData> = {
  data: TData | undefined;
  error: unknown | null;
  status: QueryStatus;
  isFetching: boolean;
  updatedAt: number;
  promise: Promise<TData> | null;
  listeners: Set<() => void>;
  gcTimer?: ReturnType<typeof setTimeout>;
  gcTime: number;
};

function keyToString(key: QueryKey) {
  return JSON.stringify(key);
}

function isBrowser() {
  return typeof window !== "undefined";
}

export class QueryClient {
  private cache = new Map<string, QueryState<unknown>>();

  private ensureState<TData>(key: string, initialData?: TData): QueryState<TData> {
    let state = this.cache.get(key) as QueryState<TData> | undefined;
    if (!state) {
      state = {
        data: initialData,
        error: null,
        status: initialData === undefined ? "idle" : "success",
        isFetching: false,
        updatedAt: initialData === undefined ? 0 : Date.now(),
        promise: null,
        listeners: new Set(),
        gcTime: 5 * 60_000,
      };
      this.cache.set(key, state as QueryState<unknown>);
    } else if (initialData !== undefined && state.data === undefined) {
      state.data = initialData;
      state.status = "success";
      state.updatedAt = Date.now();
    }
    return state;
  }

  private notify(key: string) {
    const state = this.cache.get(key);
    if (!state) return;
    for (const listener of state.listeners) listener();
  }

  getSnapshot<TData>(key: QueryKey, initialData?: TData): QueryState<TData> {
    return this.ensureState<TData>(keyToString(key), initialData);
  }

  private scheduleGc(key: string, state: QueryState<unknown>) {
    if (state.gcTimer !== undefined) clearTimeout(state.gcTimer);
    state.gcTimer = undefined;
    if (state.listeners.size || state.promise || !Number.isFinite(state.gcTime) || !isBrowser()) return;
    state.gcTimer = setTimeout(() => {
      if (this.cache.get(key) === state && !state.listeners.size && !state.promise) {
        this.cache.delete(key);
      }
    }, Math.min(Math.max(0, state.gcTime), 2_147_483_647));
  }

  subscribe(key: QueryKey, listener: () => void, initialData?: unknown, gcTime = 5 * 60_000) {
    const keyString = keyToString(key);
    const state = this.ensureState(keyString, initialData);
    if (state.gcTimer !== undefined) clearTimeout(state.gcTimer);
    state.gcTimer = undefined;
    state.gcTime = state.listeners.size ? Math.max(state.gcTime, gcTime) : gcTime;
    state.listeners.add(listener);
    return () => {
      state.listeners.delete(listener);
      this.scheduleGc(keyString, state);
    };
  }

  getQueryData<TData>(key: QueryKey): TData | undefined {
    return this.cache.get(keyToString(key))?.data as TData | undefined;
  }

  setQueryData<TData>(key: QueryKey, data: TData) {
    const keyString = keyToString(key);
    const state = this.ensureState<TData>(keyString);
    state.data = data;
    state.error = null;
    state.status = "success";
    state.isFetching = false;
    state.updatedAt = Date.now();
    state.promise = null;
    this.notify(keyString);
    this.scheduleGc(keyString, state as QueryState<unknown>);
  }

  async fetchQuery<TData>(
    key: QueryKey, queryFn: () => Promise<TData>, getDataUpdatedAt?: (data: TData) => number,
  ): Promise<TData> {
    const keyString = keyToString(key);
    const state = this.ensureState<TData>(keyString);

    if (state.promise) {
      return state.promise;
    }

    state.isFetching = true;
    state.status = state.data === undefined ? "pending" : state.status;
    state.error = null;
    const promise = Promise.resolve().then(queryFn)
      .then((data) => {
        if (state.promise !== promise) return data;
        state.data = data;
        state.error = null;
        state.status = "success";
        state.isFetching = false;
        const now = Date.now();
        const sourceTime = getDataUpdatedAt?.(data) ?? now;
        state.updatedAt = Number.isFinite(sourceTime) ? Math.max(0, Math.min(sourceTime, now)) : 0;
        state.promise = null;
        this.notify(keyString);
        this.scheduleGc(keyString, state as QueryState<unknown>);
        return data;
      })
      .catch((error) => {
        if (state.promise !== promise) throw error;
        state.error = error;
        state.status = state.data === undefined ? "error" : state.status;
        state.isFetching = false;
        state.promise = null;
        this.notify(keyString);
        this.scheduleGc(keyString, state as QueryState<unknown>);
        throw error;
      });

    state.promise = promise;
    this.notify(keyString);
    return promise;
  }

  async invalidateQueries({ queryKey }: { queryKey: QueryKey }) {
    const keyString = keyToString(queryKey);
    const state = this.cache.get(keyString);
    if (!state) return;
    // Detach obsolete work so a late completion cannot mark invalidated data fresh.
    state.updatedAt = 0;
    state.promise = null;
    state.isFetching = false;
    if (state.data === undefined) state.status = "idle";
    this.notify(keyString);
    this.scheduleGc(keyString, state);
  }
}

const QueryClientContext = createContext<QueryClient | null>(null);

export function QueryClientProvider({ client, children }: { client: QueryClient; children: ReactNode }) {
  return React.createElement(QueryClientContext.Provider, { value: client }, children);
}

export function useQueryClient() {
  const client = useContext(QueryClientContext);
  if (!client) {
    throw new Error("useQuery must be used within QueryClientProvider");
  }
  return client;
}

export function useQuery<TData>({
  queryKey,
  queryFn,
  initialData,
  staleTime = 0,
  getDataUpdatedAt,
  gcTime = 5 * 60_000,
  refetchOnMount = "always",
  refetchOnWindowFocus = false,
}: UseQueryOptions<TData>): UseQueryResult<TData> {
  const client = useQueryClient();
  const keyString = useMemo(() => keyToString(queryKey), [queryKey]);
  const queryFnRef = useRef({ key: keyString, queryFn });
  queryFnRef.current = { key: keyString, queryFn };

  const [observed, setObserved] = useState(() => ({
    key: keyString, client, snapshot: { ...client.getSnapshot<TData>(queryKey, initialData) },
  }));
  const snapshot = observed.key === keyString && observed.client === client
    ? observed.snapshot
    : client.getSnapshot<TData>(queryKey, initialData);

  useEffect(() => {
    const nextSnapshot = client.getSnapshot<TData>(queryKey, initialData);
    setObserved({ key: keyString, client, snapshot: { ...nextSnapshot } });

    const unsubscribe = client.subscribe(queryKey, () => {
      setObserved({ key: keyString, client, snapshot: { ...client.getSnapshot<TData>(queryKey) } });
    }, initialData, gcTime);

    const isStale = nextSnapshot.updatedAt === 0 || Date.now() - nextSnapshot.updatedAt >= staleTime;
    const shouldRefetch =
      nextSnapshot.data === undefined ||
      refetchOnMount === "always" ||
      (refetchOnMount === true && isStale);

    if (shouldRefetch) {
      void client.fetchQuery<TData>(queryKey, queryFnRef.current.queryFn, getDataUpdatedAt).catch(() => undefined);
    }

    let removeFocus: (() => void) | undefined;
    if (refetchOnWindowFocus && isBrowser()) {
      const onFocus = () => {
        if (queryFnRef.current.key !== keyString) return;
        const current = client.getSnapshot<TData>(queryKey, initialData);
        const currentIsStale = current.updatedAt === 0 || Date.now() - current.updatedAt >= staleTime;
        if (current.data === undefined || currentIsStale) {
          void client.fetchQuery<TData>(queryKey, queryFnRef.current.queryFn, getDataUpdatedAt).catch(() => undefined);
        }
      };
      window.addEventListener("focus", onFocus);
      removeFocus = () => window.removeEventListener("focus", onFocus);
    }

    return () => {
      unsubscribe();
      removeFocus?.();
    };
  }, [client, keyString, initialData, refetchOnMount, refetchOnWindowFocus, staleTime, gcTime, getDataUpdatedAt]);

  const refetch = useCallback(async () => {
    const loader = queryFnRef.current.key === keyString ? queryFnRef.current.queryFn : queryFn;
    const data = await client.fetchQuery<TData>(queryKey, loader, getDataUpdatedAt);
    return { data };
  }, [client, queryKey, keyString, queryFn, getDataUpdatedAt]);

  return {
    data: snapshot.data,
    error: snapshot.error,
    isPending: snapshot.status === "idle" || snapshot.status === "pending",
    isFetching: snapshot.isFetching,
    status: snapshot.status,
    refetch,
  };
}
