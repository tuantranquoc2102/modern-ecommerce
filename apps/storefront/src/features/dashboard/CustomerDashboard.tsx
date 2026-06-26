// Dual-pane Customer Asset & Identity Hub (Module E).
// Pane A: Digital Library (license keys with blur/reveal, download triggers).
// Pane B: Physical Orders (chronological tracking timeline).
import { useState } from 'react';

export interface DigitalAssetRow {
  grantId: string;
  title: string;
  kind: 'LICENSE_CODE' | 'SIGNED_FILE';
  attemptsRemaining: number;
  expiresAt: string;
  locked: boolean;
}

export interface PhysicalOrderRow {
  orderId: string;
  title: string;
  placedAt: string;
  status: 'AWAITING_PICKUP' | 'IN_TRANSIT' | 'DELIVERED';
  trackingNumber?: string;
}

// The plaintext key is NOT sent with the page — it is lazily fetched from the
// reveal endpoint only when the customer clicks, then blurred again on hide.
function LicenseKey({ grantId }: { grantId: string }) {
  const [code, setCode] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [loading, setLoading] = useState(false);

  async function toggle() {
    if (revealed) {
      setRevealed(false);
      return;
    }
    if (code === null) {
      setLoading(true);
      try {
        const res = await fetch(`/assets/grants/${grantId}/license`, { credentials: 'include' });
        if (res.ok) setCode((await res.json()).code as string);
        else setCode('— unavailable —');
      } finally {
        setLoading(false);
      }
    }
    setRevealed(true);
  }

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={loading}
      className="font-mono text-sm tracking-wider text-slate-800"
      aria-label={revealed ? 'Hide license key' : 'Reveal license key'}
    >
      <span className={revealed ? '' : 'select-none blur-sm'}>
        {revealed ? code : '••••-••••-••••-••••'}
      </span>
      <span className="ml-2 text-xs text-indigo-600">
        {loading ? '…' : revealed ? 'hide' : 'reveal'}
      </span>
    </button>
  );
}

function TrackingTimeline({ status }: { status: PhysicalOrderRow['status'] }) {
  const steps: PhysicalOrderRow['status'][] = ['AWAITING_PICKUP', 'IN_TRANSIT', 'DELIVERED'];
  const idx = steps.indexOf(status);
  return (
    <ol className="flex items-center gap-2 text-xs">
      {steps.map((s, i) => (
        <li key={s} className="flex items-center gap-2">
          <span className={`h-2 w-2 rounded-full ${i <= idx ? 'bg-emerald-500' : 'bg-slate-300'}`} />
          <span className={i <= idx ? 'text-slate-700' : 'text-slate-400'}>{s.replace('_', ' ').toLowerCase()}</span>
          {i < steps.length - 1 && <span className="text-slate-300">→</span>}
        </li>
      ))}
    </ol>
  );
}

export function CustomerDashboard({
  digital,
  physical,
}: {
  digital: DigitalAssetRow[];
  physical: PhysicalOrderRow[];
}) {
  return (
    <div className="grid gap-6 p-6 lg:grid-cols-2">
      {/* Pane A — Digital Library */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="mb-4 text-lg font-semibold text-slate-900">Digital Library</h2>
        <ul className="divide-y divide-slate-100">
          {digital.map((row) => (
            <li key={row.grantId} className="flex items-center justify-between py-3">
              <div className="space-y-1">
                <p className="text-sm font-medium text-slate-800">{row.title}</p>
                {row.kind === 'LICENSE_CODE' && <LicenseKey grantId={row.grantId} />}
                <p className="text-xs text-slate-400">
                  {row.attemptsRemaining} downloads left · expires {row.expiresAt}
                </p>
              </div>
              <button
                type="button"
                disabled={row.locked || row.attemptsRemaining === 0}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {row.locked ? 'Locked' : 'Download'}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* Pane B — Physical Orders */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="mb-4 text-lg font-semibold text-slate-900">Physical Orders</h2>
        <ul className="space-y-4">
          {physical.map((row) => (
            <li key={row.orderId} className="rounded-xl bg-slate-50 p-4">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-medium text-slate-800">{row.title}</p>
                <span className="text-xs text-slate-400">{row.placedAt}</span>
              </div>
              <TrackingTimeline status={row.status} />
              {row.trackingNumber && (
                <p className="mt-2 font-mono text-xs text-slate-500">#{row.trackingNumber}</p>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
