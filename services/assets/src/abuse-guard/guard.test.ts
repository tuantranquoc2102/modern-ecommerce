import { describe, it, expect } from 'vitest';
import { evaluateAccess, type AccessHit } from './guard';

const NOW = 1_700_000_000;
const hit = (geo: string, ago = 0): AccessHit => ({ geo, atUnix: NOW - ago });

describe('evaluateAccess (signed-URL abuse guard)', () => {
  it('allows normal single-geo access', () => {
    const v = evaluateAccess([hit('VN', 60), hit('VN', 30)], hit('VN'));
    expect(v.locked).toBe(false);
  });

  it('locks when too many distinct geos hit one grant within the window', () => {
    const recent = [hit('VN', 60), hit('US', 50), hit('DE', 40)];
    const v = evaluateAccess(recent, hit('JP'), { windowSec: 300, maxDistinctGeos: 3 });
    expect(v.locked).toBe(true);
    expect(v.reason).toBe('GEO_VELOCITY');
    expect(v.distinctGeos).toBe(4);
  });

  it('ignores hits older than the window', () => {
    const recent = [hit('US', 1000), hit('DE', 900), hit('FR', 800)]; // all stale
    const v = evaluateAccess(recent, hit('VN'), { windowSec: 300, maxDistinctGeos: 3 });
    expect(v.locked).toBe(false);
    expect(v.distinctGeos).toBe(1);
  });
});
