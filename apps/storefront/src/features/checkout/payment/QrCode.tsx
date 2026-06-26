// QR display. In production a dependency-free encoder (e.g. `qrcode`) renders
// `value` to an SVG/canvas; here we present the payload in a scannable-styled
// frame with a copy affordance so the wiring is complete and self-contained.
import { useState } from 'react';

export function QrCode({ value, caption }: { value: string; caption?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="grid h-48 w-48 place-items-center rounded-xl border-4 border-slate-900 bg-white p-3">
        <span className="break-all text-center font-mono text-[8px] leading-tight text-slate-700">{value}</span>
      </div>
      {caption && <p className="text-xs text-slate-500">{caption}</p>}
      <button
        type="button"
        onClick={async () => { await navigator.clipboard?.writeText(value); setCopied(true); }}
        className="text-xs font-medium text-indigo-600"
      >
        {copied ? 'Copied' : 'Copy payment string'}
      </button>
    </div>
  );
}
