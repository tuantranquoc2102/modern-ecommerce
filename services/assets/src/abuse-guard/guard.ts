// Abuse guard (P3): lock a signed-URL grant when access looks like a shared/leaked
// link — many distinct geos hitting the same asset within a short window.

export interface AccessHit {
  geo: string; // country/region code
  atUnix: number; // seconds
}

export interface GuardConfig {
  windowSec: number; // sliding window
  maxDistinctGeos: number; // threshold of distinct geos within window
}

export const DEFAULT_GUARD: GuardConfig = { windowSec: 300, maxDistinctGeos: 3 };

export interface GuardVerdict {
  locked: boolean;
  distinctGeos: number;
  reason?: string;
}

/**
 * Evaluate whether a new access should trip the abuse lock. `recent` are prior
 * hits for the SAME grant; `now` is the current request time.
 */
export function evaluateAccess(
  recent: AccessHit[],
  current: AccessHit,
  config: GuardConfig = DEFAULT_GUARD,
): GuardVerdict {
  const cutoff = current.atUnix - config.windowSec;
  const inWindow = [...recent, current].filter((h) => h.atUnix >= cutoff);
  const distinctGeos = new Set(inWindow.map((h) => h.geo)).size;

  if (distinctGeos > config.maxDistinctGeos) {
    return { locked: true, distinctGeos, reason: 'GEO_VELOCITY' };
  }
  return { locked: false, distinctGeos };
}
