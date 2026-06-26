import { describe, it, expect, vi } from 'vitest';
import { GhtkProvider } from './ghtk';
import { GhnProvider } from './ghn';
import { createLogisticsRouter } from './router';
import { LogisticsError, type AddressResolver, type HttpResponse, type HttpTransport } from './transport';
import type { LogisticsPort, ShippingAddress } from '../../consumers/order-paid';

const ADDRESS: ShippingAddress = { name: 'Tran', line1: '1 Le Loi', city: 'HCMC', postalCode: '70000', phone: '0900000000' };
const PARCELS = [{ sku: 'book-1', quantity: 2 }];

const resolver: AddressResolver = {
  async resolve() {
    return { provinceName: 'Hồ Chí Minh', districtName: 'Quận 1', wardName: 'Bến Nghé', ghnDistrictId: 1442, ghnWardCode: '20109' };
  },
};

function transportReturning(res: HttpResponse) {
  const post = vi.fn<HttpTransport['post']>().mockResolvedValue(res);
  return { transport: { post } as HttpTransport, post };
}

const ghtkCfg = { token: 'ghtk-token', pick: { name: 'WH', address: '99 Kho', province: 'HCM', district: 'Q1', tel: '0911' } };
const ghnCfg = { token: 'ghn-token', shopId: 12345, fromDistrictId: 1454 };

describe('GhtkProvider', () => {
  it('maps the order, sends the Token header, and returns tracking + label', async () => {
    const { transport, post } = transportReturning({ status: 200, body: { success: true, order: { label: 'S12345.MB.A1' } } });
    const provider = new GhtkProvider(transport, resolver, ghtkCfg);

    const result = await provider.createShipment({ orderId: 'order_1', toAddress: ADDRESS, parcels: PARCELS });
    expect(result).toEqual({
      carrier: 'GHTK',
      trackingNumber: 'S12345.MB.A1',
      labelUrl: expect.stringContaining('S12345.MB.A1'),
    });

    const [url, opts] = post.mock.calls[0];
    expect(url).toContain('/services/shipment/order');
    expect(opts.headers.Token).toBe('ghtk-token');
    const body = opts.body as { order: { id: string; province: string } };
    expect(body.order.id).toBe('order_1'); // idempotency ref
    expect(body.order.province).toBe('Hồ Chí Minh'); // resolved
  });

  it('throws LogisticsError when GHTK returns success:false', async () => {
    const { transport } = transportReturning({ status: 200, body: { success: false, message: 'invalid address' } });
    const provider = new GhtkProvider(transport, resolver, ghtkCfg);
    await expect(provider.createShipment({ orderId: 'o', toAddress: ADDRESS, parcels: PARCELS }))
      .rejects.toThrow(/GHTK.*invalid address/);
  });

  it('throws on a non-2xx HTTP status', async () => {
    const { transport } = transportReturning({ status: 503, body: null });
    const provider = new GhtkProvider(transport, resolver, ghtkCfg);
    await expect(provider.createShipment({ orderId: 'o', toAddress: ADDRESS, parcels: PARCELS })).rejects.toBeInstanceOf(LogisticsError);
  });
});

describe('GhnProvider', () => {
  it('maps the order with district/ward codes, sends Token+ShopId, returns order_code', async () => {
    const { transport, post } = transportReturning({ status: 200, body: { code: 200, data: { order_code: 'GHN999' } } });
    const provider = new GhnProvider(transport, resolver, ghnCfg);

    const result = await provider.createShipment({ orderId: 'order_2', toAddress: ADDRESS, parcels: PARCELS });
    expect(result.carrier).toBe('GHN');
    expect(result.trackingNumber).toBe('GHN999');

    const [url, opts] = post.mock.calls[0];
    expect(url).toContain('/shipping-order/create');
    expect(opts.headers.Token).toBe('ghn-token');
    expect(opts.headers.ShopId).toBe('12345');
    const body = opts.body as { client_order_code: string; to_district_id: number; to_ward_code: string; weight: number };
    expect(body.client_order_code).toBe('order_2'); // idempotency ref
    expect(body.to_district_id).toBe(1442);
    expect(body.to_ward_code).toBe('20109');
    expect(body.weight).toBe(1000); // 500g × 2 items
  });

  it('throws LogisticsError when GHN code is not 200', async () => {
    const { transport } = transportReturning({ status: 200, body: { code: 400, message: 'bad service id' } });
    const provider = new GhnProvider(transport, resolver, ghnCfg);
    await expect(provider.createShipment({ orderId: 'o', toAddress: ADDRESS, parcels: PARCELS })).rejects.toThrow(/GHN.*bad service id/);
  });
});

describe('createLogisticsRouter (failover)', () => {
  const ok = (carrier: string): LogisticsPort => ({ async createShipment() { return { carrier, trackingNumber: `${carrier}-1`, labelUrl: 'L' }; } });
  const fail = (carrier: string): LogisticsPort => ({ async createShipment() { throw new LogisticsError(carrier, 'down'); } });

  it('uses the first carrier when it succeeds', async () => {
    const router = createLogisticsRouter([ok('GHN'), ok('GHTK')]);
    expect((await router.createShipment({ orderId: 'o', toAddress: ADDRESS, parcels: PARCELS })).carrier).toBe('GHN');
  });

  it('fails over to the next carrier when the first errors', async () => {
    const router = createLogisticsRouter([fail('GHN'), ok('GHTK')]);
    expect((await router.createShipment({ orderId: 'o', toAddress: ADDRESS, parcels: PARCELS })).carrier).toBe('GHTK');
  });

  it('throws when every carrier fails', async () => {
    const router = createLogisticsRouter([fail('GHN'), fail('GHTK')]);
    await expect(router.createShipment({ orderId: 'o', toAddress: ADDRESS, parcels: PARCELS })).rejects.toThrow(/no carrier/);
  });
});
