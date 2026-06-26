// Adaptive checkout (P4). The rendered steps are DERIVED from cart composition,
// reusing the exact pure functions covered by the test suite — no duplicate logic.
import { useMemo, useState } from 'react';
import {
  deriveCheckoutShape,
  requiredFields,
  type CartLine,
} from '../../../../../services/checkout/src/domain/cart-shape';

interface Props {
  cart: CartLine[];
  shippingMinor?: number;
}

export function AdaptiveCheckout({ cart, shippingMinor = 0 }: Props) {
  const shape = useMemo(() => deriveCheckoutShape(cart), [cart]);
  const fields = useMemo(() => requiredFields(shape), [shape]);
  const [email, setEmail] = useState('');

  return (
    <form className="mx-auto max-w-lg space-y-6 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Checkout</h1>
        <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700">
          {shape} order
        </span>
      </header>

      {/* Contact — always required */}
      <section className="space-y-3">
        <h2 className="text-sm font-medium text-slate-500">Contact</h2>
        <input
          type="email"
          required
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        {fields.phone && (
          <input
            type="tel"
            placeholder="Phone"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        )}
      </section>

      {/* Shipping — rendered ONLY when the shape requires it */}
      {fields.shippingAddress && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-slate-500">Shipping address</h2>
          <input placeholder="Full name" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input placeholder="Street address" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="grid grid-cols-2 gap-3">
            <input placeholder="City" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input placeholder="Postal code" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
        </section>
      )}

      {fields.shippingMethod && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-slate-500">Delivery method</h2>
          <select className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            <option>GHTK — Standard</option>
            <option>GHN — Express</option>
          </select>
        </section>
      )}

      {!fields.shippingAddress && (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          Digital order — no shipping needed. Your items unlock instantly after payment.
        </p>
      )}

      <button
        type="submit"
        className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500"
      >
        Continue to payment
      </button>
    </form>
  );
}
