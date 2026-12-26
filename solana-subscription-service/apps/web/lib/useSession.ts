"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "./api";
import type { User } from "./types";

export function useSession() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const revision = useRef(0);

  const load = useCallback(() => {
    const request = ++revision.current;
    return apiFetch<{ user: User | null }>("/api/auth/me").then(data => {
      if (request === revision.current) setUser(data.user);
    }).catch(() => {
      if (request === revision.current) setUser(null);
    }).finally(() => {
      if (request === revision.current) setLoading(false);
    });
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    await load();
  }, [load]);

  useEffect(() => {
    const activeRevision = revision;
    void load();
    return () => { activeRevision.current++; };
  }, [load]);

  return { user, loading, refresh };
}
