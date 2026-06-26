// Payment step: shows only the methods valid for the order currency, handles
// MoMo's channel sub-choice, creates the intent, then hands off to the
// action renderer.
import { useMemo, useState } from 'react';
import { availableMethods, type Currency, type MomoChannel, type PaymentMethodId, type PaymentMethodMeta } from './methods';
import { createPaymentIntent, type CreateIntentBody, type PaymentIntentResult } from './api';
import { PaymentActionView } from './PaymentActionView';

interface Props {
  order: { orderId: string; amountMinor: number; currency: Currency; customer: { email: string; phone?: string }; returnUrl: string };
}

const fmt = (minor: number, currency: Currency) =>
  currency === 'VND' ? `${minor.toLocaleString('vi-VN')}₫` : `$${(minor / 100).toFixed(2)}`;

export function PaymentMethodSelector({ order }: Props) {
  const methods = useMemo(() => availableMethods(order.currency), [order.currency]);
  const [selected, setSelected] = useState<PaymentMethodId>(methods[0]?.id);
  const [channel, setChannel] = useState<MomoChannel>('QR');
  const [result, setResult] = useState<PaymentIntentResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const current = methods.find((m) => m.id === selected) as PaymentMethodMeta | undefined;

  async function pay() {
    if (!current) return;
    setBusy(true);
    setError(null);
    try {
      const body: CreateIntentBody = { ...order, channel: current.channels ? channel : undefined };
      setResult(await createPaymentIntent(current, body));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Payment failed to start');
    } finally {
      setBusy(false);
    }
  }

  // Once an intent exists, show the gateway-specific next step.
  if (result) return <PaymentActionView action={result.action} provider={result.method} />;

  return (
    <div className="mx-auto max-w-md space-y-5 p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-slate-900">Payment</h2>
        <span className="text-sm font-medium text-slate-500">{fmt(order.amountMinor, order.currency)}</span>
      </div>

      <fieldset className="space-y-2">
        {methods.map((m) => (
          <label
            key={m.id}
            className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 ${selected === m.id ? 'border-indigo-600 bg-indigo-50' : 'border-slate-200'}`}
          >
            <input type="radio" name="method" checked={selected === m.id} onChange={() => setSelected(m.id)} className="accent-indigo-600" />
            <span className="flex-1">
              <span className="block text-sm font-medium text-slate-800">{m.label}</span>
              <span className="block text-xs text-slate-500">{m.description}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {current?.channels && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-slate-500">MoMo method</p>
          <div className="flex gap-2">
            {current.channels.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setChannel(c)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium ${channel === c ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'}`}
              >
                {c === 'APP' ? 'Open app' : c === 'QR' ? 'QR code' : 'Web'}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}

      <button
        type="button"
        onClick={pay}
        disabled={busy || !current}
        className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:bg-slate-300"
      >
        {busy ? 'Starting…' : `Pay with ${current?.label ?? '—'}`}
      </button>
    </div>
  );
}
