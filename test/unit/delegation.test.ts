import { describe, expect, it } from 'vitest';
import {
  blocksUntilImportanceRecalculation,
  classifyHarvesterBalance,
  deriveVerdict,
  GAP_WARN_ONE_IN,
  harvestGapChance,
  hasKey,
  nextImportanceRecalculationHeight,
  sameKey,
} from '../../src/domain/delegation.js';
import {
  isPersistentDelegationMessage,
  PERSISTENT_DELEGATION_MARKER,
} from '../../src/domain/message.js';

const s = (...statuses: Array<'ok' | 'warn' | 'fail' | 'unknown'>) =>
  statuses.map((status) => ({ status }));

describe('deriveVerdict', () => {
  it('is active when every check is ok', () => {
    expect(deriveVerdict(s('ok', 'ok', 'ok'))).toBe('active');
  });
  it('stays active when checks only warn', () => {
    expect(deriveVerdict(s('ok', 'warn', 'ok', 'warn'))).toBe('active');
  });
  it('is cannot_verify when something is unknown and nothing failed', () => {
    expect(deriveVerdict(s('ok', 'warn', 'unknown'))).toBe('cannot_verify');
  });
  it('is not_active as soon as one check fails, even with unknowns', () => {
    expect(deriveVerdict(s('ok', 'unknown', 'fail', 'warn'))).toBe('not_active');
    expect(deriveVerdict(s('fail'))).toBe('not_active');
  });
  it('treats an empty list as active (nothing contradicts it)', () => {
    expect(deriveVerdict([])).toBe('active');
  });
});

describe('classifyHarvesterBalance', () => {
  // mainnet: 10,000 to 50,000,000 XYM (6 decimals), both inclusive as in catapult's canHarvest.
  const min = 10_000_000_000n;
  const max = 50_000_000_000_000n;
  it('is within the limits from the minimum to the maximum, both included', () => {
    expect(classifyHarvesterBalance(min, min, max)).toBe('within');
    expect(classifyHarvesterBalance(4_321_000_000_000n, min, max)).toBe('within');
    expect(classifyHarvesterBalance(max, min, max)).toBe('within');
  });
  it('is below one unit under the minimum and above one unit over the maximum', () => {
    expect(classifyHarvesterBalance(min - 1n, min, max)).toBe('below');
    expect(classifyHarvesterBalance(0n, min, max)).toBe('below');
    expect(classifyHarvesterBalance(max + 1n, min, max)).toBe('above');
  });
});

describe('importance recalculation', () => {
  it('finds the next multiple of importanceGrouping', () => {
    expect(nextImportanceRecalculationHeight(5_763_675, 720)).toBe(5_764_320);
    expect(blocksUntilImportanceRecalculation(5_763_675, 720)).toBe(645);
  });
  it('is a full grouping away when the current height is exactly a multiple', () => {
    expect(nextImportanceRecalculationHeight(1440, 720)).toBe(2160);
    expect(blocksUntilImportanceRecalculation(1440, 720)).toBe(720);
  });
  it('is one block away just before a multiple', () => {
    expect(blocksUntilImportanceRecalculation(719, 720)).toBe(1);
  });
  it('rejects a non-positive grouping or a negative height', () => {
    expect(() => nextImportanceRecalculationHeight(10, 0)).toThrow(/importanceGrouping/);
    expect(() => nextImportanceRecalculationHeight(-1, 720)).toThrow(/currentHeight/);
  });
});

describe('harvestGapChance', () => {
  const LIMIT = 1 / GAP_WARN_ONE_IN;
  /** 7 days of 30-second blocks, ending at height 20,160. */
  const week = (gap: number, blocks: number) =>
    harvestGapChance({ fromHeight: 1, toHeight: 20_160, lastHeight: 20_160 - gap, blocks });

  it('is the part of the window up to the newest block, to the power of the number of blocks', () => {
    const chance = (lastHeight: number, blocks: number) =>
      harvestGapChance({ fromHeight: 101, toHeight: 110, lastHeight, blocks });
    expect(chance(105, 1)).toBe(0.5);
    expect(chance(105, 2)).toBe(0.25);
    expect(chance(109, 2)).toBeCloseTo(0.81, 12);
    expect(chance(101, 1)).toBe(0.1);
  });

  it('is 1 when there is nothing to judge', () => {
    const at = { fromHeight: 101, toHeight: 110 };
    expect(harvestGapChance({ ...at, lastHeight: 101, blocks: 0 })).toBe(1);
    expect(harvestGapChance({ ...at, lastHeight: 110, blocks: 50 })).toBe(1);
    // Harvested while the account was being read: above the height the window ends at.
    expect(harvestGapChance({ ...at, lastHeight: 111, blocks: 50 })).toBe(1);
    expect(harvestGapChance({ fromHeight: 1, toHeight: 0, lastHeight: 0, blocks: 1 })).toBe(1);
  });

  it('falls below the limit at a gap of about a day for an account with 57 blocks in the window', () => {
    // 1 - 0.0001^(1/57) = 14.9 % of the window: 3,007 blocks, 25 hours.
    expect(week(3_000, 57)).toBeGreaterThan(LIMIT);
    expect(week(3_020, 57)).toBeLessThan(LIMIT);
  });

  it('is not reached by a stop at a pace of 25 blocks per window, but is at 26', () => {
    // A stop lowers the count too: at `pace` blocks per window, `pace * kept` are left.
    const lowest = (pace: number) =>
      Math.min(
        ...Array.from({ length: 201 }, (_, i) => week(i * 100, pace * (1 - (i * 100) / 20_160))),
      );
    expect(lowest(25)).toBeGreaterThan(LIMIT);
    expect(lowest(26)).toBeLessThan(LIMIT);
  });
});

describe('key helpers', () => {
  it('hasKey accepts a non-empty string only', () => {
    expect(hasKey('AB')).toBe(true);
    expect(hasKey('')).toBe(false);
    expect(hasKey('   ')).toBe(false);
    expect(hasKey(null)).toBe(false);
    expect(hasKey(undefined)).toBe(false);
  });
  it('sameKey compares case-insensitively and never matches a missing key', () => {
    expect(sameKey('abcd', 'ABCD')).toBe(true);
    expect(sameKey('abcd', 'abce')).toBe(false);
    expect(sameKey(null, null)).toBe(false);
    expect(sameKey('abcd', undefined)).toBe(false);
  });
});

describe('isPersistentDelegationMessage', () => {
  it('accepts the marker followed by a payload, in either case', () => {
    expect(isPersistentDelegationMessage(`${PERSISTENT_DELEGATION_MARKER}00`)).toBe(true);
    expect(isPersistentDelegationMessage(`${PERSISTENT_DELEGATION_MARKER.toLowerCase()}aa`)).toBe(
      true,
    );
  });
  it('rejects the marker alone (catapult requires MessageSize > 8)', () => {
    expect(isPersistentDelegationMessage(PERSISTENT_DELEGATION_MARKER)).toBe(false);
  });
  it('rejects a 0xFE message whose remaining marker bytes differ', () => {
    expect(isPersistentDelegationMessage('FE00000000000000AA')).toBe(false);
  });
  it('rejects plain, encrypted, empty and odd-length messages', () => {
    expect(isPersistentDelegationMessage('0068656C6C6F')).toBe(false);
    expect(isPersistentDelegationMessage('01AB')).toBe(false);
    expect(isPersistentDelegationMessage('')).toBe(false);
    expect(isPersistentDelegationMessage(undefined)).toBe(false);
    expect(isPersistentDelegationMessage(`${PERSISTENT_DELEGATION_MARKER}A`)).toBe(false);
  });
});
