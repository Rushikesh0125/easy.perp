/* Calls to our Worker API with the Privy access token. */
import { useAuth } from "../auth/store";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const token = await useAuth.getState().api?.getToken();
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (init.json !== undefined) headers.set("content-type", "application/json");
  const r = await fetch(`/api${path}`, {
    ...init,
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError((body as { error?: string }).error ?? `request failed (${r.status})`, r.status);
  return body as T;
}

export async function refreshBalances() {
  try {
    const b = await api<{ sol: number; usdc: number }>("/balances");
    useAuth.setState({ balances: b });
  } catch {
    useAuth.setState({ balances: null });
  }
}
