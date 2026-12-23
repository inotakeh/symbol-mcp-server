/**
 * Delegated-harvesting diagnosis: the pure rules behind symbol_delegation_diagnose. No REST
 * access here; the tool gathers the facts and these functions turn them into checks and a verdict.
 */

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'unknown';

export interface DiagnoseCheck {
  readonly id: string;
  readonly status: CheckStatus;
  /** What was observed. */
  readonly detail: string;
  /** What to do about it; null when nothing is needed. */
  readonly hint: string | null;
}

export type Verdict = 'active' | 'not_active' | 'cannot_verify';

/**
 * Any fail -> not_active. No fail but at least one unknown -> cannot_verify (a step could not be
 * checked from the configured node). Otherwise active, even when some checks only warn.
 */
export function deriveVerdict(checks: ReadonlyArray<{ readonly status: CheckStatus }>): Verdict {
  if (checks.some((c) => c.status === 'fail')) return 'not_active';
  if (checks.some((c) => c.status === 'unknown')) return 'cannot_verify';
  return 'active';
}

export type HarvesterBalance = 'below' | 'within' | 'above';

/**
 * Where a balance of the harvesting mosaic stands against the harvesting limits: the rule of the
 * balance_in_range check of symbol_delegation_diagnose. Both bounds are inclusive:
 * catapult's ImportanceView::canHarvest (client/catapult/src/catapult/cache_core/ImportanceView.cpp)
 * needs minHarvesterBalance <= balance <= maxHarvesterBalance, and an account outside that range
 * cannot harvest at all; nothing is capped. Importance is only assigned from minHarvesterBalance
 * up (HighValueAccounts.cpp: balance >= MinHarvesterBalance).
 */
export function classifyHarvesterBalance(
  balance: bigint,
  minHarvesterBalance: bigint,
  maxHarvesterBalance: bigint,
): HarvesterBalance {
  if (balance < minHarvesterBalance) return 'below';
  if (balance > maxHarvesterBalance) return 'above';
  return 'within';
}

/**
 * The recent_harvest check warns when the gap since the newest harvested block has a chance below
 * 1 in this many at a steady pace. A policy constant, not a network constant.
 */
export const GAP_WARN_ONE_IN = 10_000;

/**
 * The chance of a gap at least as long as the one from `lastHeight` to `toHeight`, given the number
 * of blocks harvested in `fromHeight`..`toHeight`. While the importance of an account stays the
 * same, each block it harvests is equally likely to be any block of the window, so all of them lie
 * at `lastHeight` or below with the chance (part of the window up to lastHeight) ^ blocks.
 *
 * The more blocks an account harvests, the shorter the gap that stands out: at 67 blocks in 7 days
 * it takes about a day. An account at a pace of fewer than about 25 blocks per window practically
 * never reaches GAP_WARN_ONE_IN, because a stop also lowers the count; for such an account the
 * check warns when the window holds no block at all.
 *
 * 1 (nothing to judge) without a block, or when the newest one is at the end of the window or
 * above it (harvested while the account was being read).
 */
export function harvestGapChance(input: {
  readonly fromHeight: number;
  readonly toHeight: number;
  readonly lastHeight: number;
  readonly blocks: number;
}): number {
  const window = input.toHeight - input.fromHeight + 1;
  const upToLast = input.lastHeight - input.fromHeight + 1;
  if (input.blocks < 1 || window < 1 || upToLast >= window) return 1;
  return (Math.max(0, upToLast) / window) ** input.blocks;
}

/** Height of the next importance recalculation: the next multiple of `importanceGrouping`. */
export function nextImportanceRecalculationHeight(
  currentHeight: number,
  importanceGrouping: number,
): number {
  if (!Number.isInteger(importanceGrouping) || importanceGrouping <= 0) {
    throw new Error('importanceGrouping must be a positive integer');
  }
  if (!Number.isInteger(currentHeight) || currentHeight < 0) {
    throw new Error('currentHeight must be a non-negative integer');
  }
  return (Math.floor(currentHeight / importanceGrouping) + 1) * importanceGrouping;
}

/** Blocks from `currentHeight` until the next importance recalculation (1 .. importanceGrouping). */
export function blocksUntilImportanceRecalculation(
  currentHeight: number,
  importanceGrouping: number,
): number {
  return nextImportanceRecalculationHeight(currentHeight, importanceGrouping) - currentHeight;
}

/** A supplemental key is present when the node returned a non-empty public key for it. */
export function hasKey(publicKey: string | null | undefined): publicKey is string {
  return typeof publicKey === 'string' && publicKey.trim().length > 0;
}

/** Case-insensitive public key comparison (catapult-rest returns upper-case hex; users may not). */
export function sameKey(a: string | null | undefined, b: string | null | undefined): boolean {
  return hasKey(a) && hasKey(b) && a.trim().toUpperCase() === b.trim().toUpperCase();
}
