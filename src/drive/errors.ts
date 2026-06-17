export function isAuthError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; status?: unknown; message?: unknown; response?: { status?: unknown; data?: { error?: unknown } } };
  if (e.code === 401 || e.code === "401" || e.status === 401) return true;
  if (e.response?.status === 401) return true;
  if (e.response?.data?.error === "invalid_grant") return true;
  if (typeof e.message === "string" && e.message.includes("invalid_grant")) return true;
  return false;
}
