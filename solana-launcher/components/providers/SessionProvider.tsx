"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { fetchCurrentUser } from "@/lib/clientAuth";

export type BrowserSession =
  | { status: "loading" | "anonymous" | "unavailable" }
  | { status: "authenticated"; username: string };

const SessionContext = createContext<{
  session: BrowserSession;
  refresh: () => void;
}>({ session: { status: "loading" }, refresh: () => {} });

export function SessionProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [session, setSession] = useState<BrowserSession>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchCurrentUser(controller.signal).then(user => {
      if (controller.signal.aborted) return;
      setSession(user ? { status: "authenticated", username: user.username } : { status: "anonymous" });
    }).catch(() => {
      if (!controller.signal.aborted) setSession({ status: "unavailable" });
    });
    return () => controller.abort();
  }, [pathname, revision]);

  return <SessionContext.Provider value={{ session, refresh }}>{children}</SessionContext.Provider>;
}

export function useSession() {
  return useContext(SessionContext);
}
