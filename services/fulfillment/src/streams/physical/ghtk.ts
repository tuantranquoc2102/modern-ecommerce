// GHTK (Giao Hàng Tiết Kiệm) adapter. Implements LogisticsPort.
// API: POST {base}/services/shipment/order  with a `Token` header.
import type { LogisticsPort } from '../../consumers/order-paid';
import { LogisticsError, type AddressResolver, type HttpTransport } from './transport';

export interface GhtkConfig {
  token: string;
  baseUrl?: string; // default GHTK prod
  /** Pickup (warehouse) details required by GHTK. */
  pick: { name: string; address: string; province: string; district: string; tel: string };
  defaultItemWeightGram?: number; // used when catalog weight isn't supplied
}

interface GhtkResponse {
  success?: boolean;
  message?: string;
  order?: { label?: string; tracking_id?: number; estimated_deliver_time?: string };
}

const DEFAULT_BASE = 'https://services.giaohangtietkiem.vn';

export class GhtkProvider implements LogisticsPort {
  readonly carrier = 'GHTK';
  constructor(
    private readonly transport: HttpTransport,
    private readonly resolver: AddressResolver,
    private readonly config: GhtkConfig,
  ) {}

  async createShipment(input: Parameters<LogisticsPort['createShipment']>[0]) {
    const base = this.config.baseUrl ?? DEFAULT_BASE;
    const wGram = this.config.defaultItemWeightGram ?? 500;
    const dest = await this.resolver.resolve(input.toAddress);

    const products = input.parcels.map((p) => ({
      name: p.sku,
      weight: (wGram * p.quantity) / 1000, // GHTK expects kg
      quantity: p.quantity,
    }));

    const body = {
      products,
      order: {
        id: input.orderId, // client ref → GHTK dedupes retries on this id
        pick_name: this.config.pick.name,
        pick_address: this.config.pick.address,
        pick_province: this.config.pick.province,
        pick_district: this.config.pick.district,
        pick_tel: this.config.pick.tel,
        name: input.toAddress.name,
        tel: input.toAddress.phone,
        address: input.toAddress.line1,
        province: dest.provinceName,
        district: dest.districtName,
        ward: dest.wardName,
        hamlet: 'Khác',
        is_freeship: 0,
      },
    };

    const res = await this.transport.post(`${base}/services/shipment/order`, {
      headers: { Token: this.config.token },
      body,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new LogisticsError('GHTK', `http ${res.status}`);
    }
    const data = res.body as GhtkResponse;
    if (!data?.success || !data.order?.label) {
      throw new LogisticsError('GHTK', data?.message ?? 'order creation failed');
    }

    return {
      carrier: 'GHTK',
      trackingNumber: data.order.label,
      labelUrl: `${base}/services/label/${encodeURIComponent(data.order.label)}`,
    };
  }
}
