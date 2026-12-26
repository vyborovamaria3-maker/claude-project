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
