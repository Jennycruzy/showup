// While our server restarts, the proxy in front of it answers 502-504 and the request never reached it,
// so it is safe to send it again. Calls to our own address wait up to about 40 seconds before giving up.
const WAITS_MS = [1000, 2000, 4000, 8000, 10000, 15000];
const plainFetch = globalThis.fetch.bind(globalThis);
export async function patientFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? new URL(input, location.href) : input instanceof URL ? input : null;
  const resendable = url !== null && url.origin === location.origin && (init?.body === undefined || init?.body === null || typeof init.body === "string");
  for (let i = 0; ; i++) {
    try {
      const res = await plainFetch(input, init);
      if (!resendable || i >= WAITS_MS.length || res.status < 502 || res.status > 504) return res;
    } catch (error) {
      if (!resendable || i >= WAITS_MS.length || (error as Error)?.name === "AbortError") throw error;
    }
    await new Promise((r) => setTimeout(r, WAITS_MS[i]));
  }
}
globalThis.fetch = patientFetch as typeof fetch;

/** One call to our server. A refused call carries the server's own plain sentence. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = Record<string, any>>(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) throw new ApiError(json.error ?? "ERROR", json.message ?? "Something went wrong. Nothing was charged.");
  return json as T;
}
