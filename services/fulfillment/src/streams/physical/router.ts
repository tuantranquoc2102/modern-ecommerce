// Logistics router — implements LogisticsPort by delegating to an ordered list
// of carriers, failing over to the next when one errors. This makes the carrier
// choice a policy decision the fulfillment consumer never has to know about.
import type { LogisticsPort } from '../../consumers/order-paid';
import { LogisticsError } from './transport';

export function createLogisticsRouter(carriers: LogisticsPort[]): LogisticsPort {
  if (carriers.length === 0) throw new Error('router needs at least one carrier');
  return {
    async createShipment(input) {
      let lastErr: unknown;
      for (const carrier of carriers) {
        try {
          return await carrier.createShipment(input);
        } catch (err) {
          lastErr = err; // try the next carrier
        }
      }
      const reason = lastErr instanceof Error ? lastErr.message : 'all carriers failed';
      throw new LogisticsError('ROUTER', `no carrier could create the shipment: ${reason}`);
    },
  };
}
