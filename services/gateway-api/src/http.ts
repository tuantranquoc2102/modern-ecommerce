// Production fetch-based HTTP transport. Structurally satisfies the (identical)
// HttpTransport interfaces of the MoMo and PayPal clients.
export interface HttpResponse {
  status: number;
  body: unknown;
}

export interface HttpTransport {
  post(url: string, opts: { headers: Record<string, string>; body: unknown }): Promise<HttpResponse>;
}

export function fetchTransport(): HttpTransport {
  return {
    async post(url, { headers, body }) {
      const isString = typeof body === 'string';
      const res = await fetch(url, {
        method: 'POST',
        headers: { ...(isString ? {} : { 'content-type': 'application/json' }), ...headers },
        body: isString ? (body as string) : JSON.stringify(body),
      });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = text;
      }
      return { status: res.status, body: parsed };
    },
  };
}
