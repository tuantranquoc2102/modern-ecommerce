// GHN (Giao Hàng Nhanh) adapter. Implements LogisticsPort.
// API: POST {base}/shiip/public-api/v2/shipping-order/create
//      headers: Token, ShopId. Response: { code, message, data: { order_code } }.
import type { LogisticsPort } from '../../consumers/order-paid';
import { LogisticsError, type AddressResolver, type HttpTransport } from './transport';

export interface GhnConfig {
  token: string;
  shopId: number;
  baseUrl?: string;
  fromDistrictId: number;
  serviceTypeId?: number; // 2 = standard
  defaultItemWeightGram?: number;
}

interface GhnResponse {
  code?: number;
  message?: string;
  data?: { order_code?: string; expected_delivery_time?: string };
}

const DEFAULT_BASE = 'https://online-gateway.ghn.vn';
const GHN_OK = 200;

export class GhnProvider implements LogisticsPort {
  readonly carrier = 'GHN';
  constructor(
    private readonly transport: HttpTransport,
    private readonly resolver: AddressResolver,
    private readonly config: GhnConfig,
  ) {}

  async createShipment(input: Parameters<LogisticsPort['createShipment']>[0]) {
    const base = this.config.baseUrl ?? DEFAULT_BASE;
    const wGram = this.config.defaultItemWeightGram ?? 500;
    const dest = await this.resolver.resolve(input.toAddress);
    const totalWeight = input.parcels.reduce((sum, p) => sum + wGram * p.quantity, 0);

    const body = {
      client_order_code: input.orderId, // idempotent retries
      to_name: input.toAddress.name,
      to_phone: input.toAddress.phone,
      to_address: input.toAddress.line1,
      to_ward_code: dest.ghnWardCode,
      to_district_id: dest.ghnDistrictId,
      from_district_id: this.config.fromDistrictId,
      weight: totalWeight, // grams
      service_type_id: this.config.serviceTypeId ?? 2,
      payment_type_id: 1, // shop pays freight
      required_note: 'KHONGCHOXEMHANG',
      items: input.parcels.map((p) => ({ name: p.sku, quantity: p.quantity, weight: wGram })),
    };

    const res = await this.transport.post(`${base}/shiip/public-api/v2/shipping-order/create`, {
      headers: { Token: this.config.token, ShopId: String(this.config.shopId) },
      body,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new LogisticsError('GHN', `http ${res.status}`);
    }
    const data = res.body as GhnResponse;
    if (data?.code !== GHN_OK || !data.data?.order_code) {
      throw new LogisticsError('GHN', data?.message ?? `unexpected code ${data?.code}`);
    }

    const orderCode = data.data.order_code;
    return {
      carrier: 'GHN',
      trackingNumber: orderCode,
      labelUrl: `${base}/shiip/public-api/v2/a5/gen-token?order_codes=${encodeURIComponent(orderCode)}`,
    };
  }
}
