import { useState } from 'react';
import { AdaptiveCheckout } from './features/checkout/AdaptiveCheckout';
import { PaymentMethodSelector } from './features/checkout/payment/PaymentMethodSelector';
import { CustomerDashboard } from './features/dashboard/CustomerDashboard';
import type { CartLine } from '../../../services/checkout/src/domain/cart-shape';
import type { Currency } from './features/checkout/payment/methods';

type Tab = 'checkout' | 'payment' | 'dashboard';
type CartKind = 'DIGITAL' | 'PHYSICAL' | 'MIXED';

const CARTS: Record<CartKind, CartLine[]> = {
  DIGITAL: [{ sku: 'ebook', productType: 'DIGITAL', quantity: 1 }],
  PHYSICAL: [{ sku: 'book', productType: 'PHYSICAL', quantity: 1 }],
  MIXED: [
    { sku: 'book', productType: 'PHYSICAL', quantity: 1 },
    { sku: 'audiobook', productType: 'DIGITAL', quantity: 1 },
  ],
};

const SAMPLE_DIGITAL = [
  { grantId: 'g1', title: 'Office 2026 License', kind: 'LICENSE_CODE' as const, attemptsRemaining: 3, expiresAt: '2026-06-27', locked: false },
  { grantId: 'g2', title: 'Designing Data-Intensive Apps (PDF)', kind: 'SIGNED_FILE' as const, attemptsRemaining: 2, expiresAt: '2026-06-27', locked: false },
  { grantId: 'g3', title: 'Leaked-link asset', kind: 'SIGNED_FILE' as const, attemptsRemaining: 0, expiresAt: '2026-06-27', locked: true },
];
const SAMPLE_PHYSICAL = [
  { orderId: 'o1', title: 'Clean Architecture (hardcover)', placedAt: '2026-06-24', status: 'IN_TRANSIT' as const, trackingNumber: 'GHN12345' },
  { orderId: 'o2', title: 'Mechanical Keyboard', placedAt: '2026-06-20', status: 'DELIVERED' as const, trackingNumber: 'GHTK99' },
];

function TabButton({ id, tab, setTab, children }: { id: Tab; tab: Tab; setTab: (t: Tab) => void; children: string }) {
  return (
    <button
      type="button"
      onClick={() => setTab(id)}
      className={`rounded-lg px-3 py-1.5 text-sm font-medium ${tab === id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
    >
      {children}
    </button>
  );
}

export function App() {
  const [tab, setTab] = useState<Tab>('checkout');
  const [cartKind, setCartKind] = useState<CartKind>('MIXED');
  const [currency, setCurrency] = useState<Currency>('USD');

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between p-4">
          <h1 className="text-base font-semibold">Hybrid Commerce</h1>
          <nav className="flex gap-1">
            <TabButton id="checkout" tab={tab} setTab={setTab}>Checkout</TabButton>
            <TabButton id="payment" tab={tab} setTab={setTab}>Payment</TabButton>
            <TabButton id="dashboard" tab={tab} setTab={setTab}>Dashboard</TabButton>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-3xl">
        {tab === 'checkout' && (
          <div>
            <div className="flex items-center gap-2 p-4 pb-0 text-xs">
              <span className="text-slate-500">Cart:</span>
              {(['DIGITAL', 'PHYSICAL', 'MIXED'] as CartKind[]).map((k) => (
                <button key={k} type="button" onClick={() => setCartKind(k)} className={`rounded px-2 py-1 ${cartKind === k ? 'bg-indigo-600 text-white' : 'bg-slate-100'}`}>{k}</button>
              ))}
            </div>
            <AdaptiveCheckout cart={CARTS[cartKind]} shippingMinor={3000} />
          </div>
        )}

        {tab === 'payment' && (
          <div>
            <div className="flex items-center gap-2 p-4 pb-0 text-xs">
              <span className="text-slate-500">Currency:</span>
              {(['USD', 'VND'] as Currency[]).map((c) => (
                <button key={c} type="button" onClick={() => setCurrency(c)} className={`rounded px-2 py-1 ${currency === c ? 'bg-indigo-600 text-white' : 'bg-slate-100'}`}>{c}</button>
              ))}
            </div>
            <PaymentMethodSelector
              order={{ orderId: 'demo-order', amountMinor: currency === 'USD' ? 2599 : 250000, currency, customer: { email: 'demo@shop.test' }, returnUrl: 'https://shop.test/return' }}
            />
          </div>
        )}

        {tab === 'dashboard' && <CustomerDashboard digital={SAMPLE_DIGITAL} physical={SAMPLE_PHYSICAL} />}
      </main>
    </div>
  );
}
