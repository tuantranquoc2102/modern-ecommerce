// Shared plumbing for the logistics adapters. The HTTP transport is injectable
// so providers are unit-testable without network; fetchTransport() is the
// production impl.
import type { ShippingAddress } from '../../consumers/order-paid';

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
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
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

/** Thrown on any carrier failure. The consumer catches it → marks the line
 *  FAILED (and retries on the next ORDER.PAID redelivery). */
export class LogisticsError extends Error {
  constructor(public readonly carrier: string, message: string) {
    super(`[${carrier}] ${message}`);
    this.name = 'LogisticsError';
  }
}

// VN carriers key destinations by their own province/district/ward codes, which
// our flat ShippingAddress doesn't carry. A resolver maps an address to each
// carrier's location codes (in prod: a cached lookup against the carrier's
// master-data API).
export interface ResolvedAddress {
  provinceName: string;
  districtName: string;
  wardName: string;
  ghnDistrictId: number;
  ghnWardCode: string;
}

export interface AddressResolver {
  resolve(addr: ShippingAddress): Promise<ResolvedAddress>;
}
