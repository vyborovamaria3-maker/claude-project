export function clearLegacyAuthStorage(): void {
  if (typeof window === "undefined") return;
  try {
    for (const key of ["potapoff.access_token", "potapoff.auth_meta", "jwt_token"]) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Storage restrictions must not prevent cookie-based login or logout.
  }
}

export function authHeaders(extra: HeadersInit = {}): HeadersInit {
  // Same-origin requests carry the HttpOnly session cookie automatically.
  return new Headers(extra);
}

export async function fetchCurrentUser(signal?: AbortSignal): Promise<{ username: string } | null> {
  const response = await fetch("/api/auth/session", {
    credentials: "same-origin", cache: "no-store", redirect: "error", signal,
  });
  if (!response.ok) throw new Error("Session unavailable");
  const data = await response.json();
  if (data?.authenticated === false) return null;
  if (data?.authenticated === true && typeof data.username === "string" && data.username.trim()) {
    return { username: data.username.trim() };
  }
  throw new Error("Invalid session response");
}
