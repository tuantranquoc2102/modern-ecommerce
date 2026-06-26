// Renders the next step purely from the discriminated action.kind — the same
// four renderers cover all four gateways. The provider that produced the action
// is irrelevant here; only its shape matters.
import { useEffect } from 'react';
import type { PaymentAction } from './api';
import { QrCode } from './QrCode';

export function PaymentActionView({ action, provider }: { action: PaymentAction; provider: string }) {
  switch (action.kind) {
    case 'REDIRECT':
      return <RedirectStep url={action.url} label={`Continue to ${provider}`} />;
    case 'APPROVE':
      return <RedirectStep url={action.approveUrl} label="Approve with PayPal" />;
    case 'QR':
      return (
        <div className="flex flex-col items-center gap-2">
          <QrCode value={action.payload} caption={`Scan to pay · expires ${new Date(action.expiresAt).toLocaleTimeString()}`} />
        </div>
      );
    case 'CLIENT_SECRET':
      return <CardForm clientSecret={action.clientSecret} />;
  }
}

function RedirectStep({ url, label }: { url: string; label: string }) {
  // Auto-forward to the hosted/approval page; the link is the no-JS fallback.
  useEffect(() => { window.location.assign(url); }, [url]);
  return (
    <a href={url} className="block w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-indigo-500">
      {label}
    </a>
  );
}

function CardForm({ clientSecret }: { clientSecret: string }) {
  // Stripe Elements mounts against this client secret in production.
  return (
    <div className="space-y-3">
      <div data-stripe-client-secret={clientSecret} className="rounded-lg border border-slate-300 p-4 text-sm text-slate-500">
        Card details (Stripe Elements mounts here)
      </div>
      <button type="button" className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white">
        Pay now
      </button>
    </div>
  );
}
