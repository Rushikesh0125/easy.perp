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
  let r: Response;
  try {
    r = await fetch(`/api${path}`, {
      ...init,
      headers,
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
  } catch {
    // The request never got an answer: offline, or the connection dropped.
    throw new ApiError(
      navigator.onLine === false
        ? "You're offline. Reconnect and try again."
        : "We couldn't reach easy.perp just now. Check your connection and try again.",
      0,
    );
  }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (body as { error?: string }).error;
    if (msg) throw new ApiError(msg, r.status);
    throw new ApiError(
      r.status >= 500
        ? "Something went wrong on our side. Your money is safe. Try again in a moment."
        : "That didn't work. Try again.",
      r.status,
    );
  }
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
