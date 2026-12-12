/** Small JSON-RPC helper for the chain node and the LSP. */
export async function rpcCall<T>(
  url: string,
  method: string,
  params: unknown[] | Record<string, unknown> = [],
  token?: string,
  timeoutMs = 15_000,
): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = (await response.json()) as { result?: T; error?: { code: number; message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}
