import * as z from 'zod/v4';
import { RestError } from '../client/rest.js';
import {
  AccountInfoSchema,
  ChainInfoSchema,
  MosaicInfoSchema,
  NodeInfoSchema,
  type TransactionPage,
  TransactionPageSchema,
  type TransactionStatementInfo,
  TransactionStatementPageSchema,
  UnlockedAccountSchema,
} from '../client/schemas.js';
import type { AppContext } from '../context.js';
import { hexAddressToBase32, publicKeyToAddress } from '../domain/address.js';
import { formatAmount } from '../domain/amount.js';
import {
  blocksUntilImportanceRecalculation,
  type CheckStatus,
  classifyHarvesterBalance,
  type DiagnoseCheck,
  deriveVerdict,
  GAP_WARN_ONE_IN,
  harvestGapChance,
  hasKey,
  nextImportanceRecalculationHeight,
  sameKey,
} from '../domain/delegation.js';
import { parseHeight } from '../domain/epoch.js';
import { aggregateHarvestIncome, type HarvestShares } from '../domain/harvesting.js';
import { isPersistentDelegationMessage } from '../domain/message.js';
import { mosaicLabel } from '../domain/quote.js';
import { receiptTypeCode } from '../domain/receipttype.js';
import type { CleanedText } from '../domain/sanitize.js';
import {
  approximateDuration,
  formatInstantText,
  type Instant,
  networkTimestampToDate,
} from '../domain/time.js';
import { parseTransactionType } from '../domain/txtype.js';
import {
  ACCOUNT_ARG_FORMS,
  AccountResolutionSchema,
  resolveAccountInput,
  withResolutionPrefix,
} from './_accounts.js';
import { CheckSchema, check, stripOkHints, unknownChecks } from './_checks.js';
import { defineTool, formatInteger, maskIdentifier, nullable } from './_shared.js';
import { InstantSchema } from './_transactions.js';
import { ACCOUNT_TYPES } from './symbol_account_get.js';

export const MIN_RECENT_DAYS = 1;
export const MAX_RECENT_DAYS = 30;
export const DEFAULT_RECENT_DAYS = 7;
/** Receipt pages read for the recent-harvest check (100 rows each, newest first). */
export const MAX_RECENT_HARVEST_PAGES = 20;
const STATEMENT_PAGE_SIZE = 100;
/** Transfers inspected for the delegation request (one page, newest first). */
const DELEGATION_REQUEST_PAGE_SIZE = 100;
const ZERO_KEY = '0'.repeat(64);
const MS_PER_DAY = 86_400_000;

/** AccountTypeEnum value 1: balance-holding account linked to a remote harvester (symbol-openapi). */
const ACCOUNT_TYPE_MAIN = 1;

const inputSchema = z.object({
  account: z
    .string()
    .min(1)
    .describe(
      `Account whose delegated harvesting to diagnose: ${ACCOUNT_ARG_FORMS} Pass the main (balance-holding) account, not the remote key.`,
    ),
  recentDays: z
    .number()
    .int()
    .min(MIN_RECENT_DAYS)
    .max(MAX_RECENT_DAYS)
    .default(DEFAULT_RECENT_DAYS)
    .describe(
      `How many recent days to search for harvested blocks as evidence that delegation works, ${MIN_RECENT_DAYS} to ${MAX_RECENT_DAYS} (default ${DEFAULT_RECENT_DAYS}).`,
    ),
  format: z
    .enum(['concise', 'detailed'])
    .default('concise')
    .describe(
      'concise (default): hints only on checks that are not ok. detailed: also the hints of the ok checks (what was compared). In both, an unknown check that could not be made, because of an earlier result or missing data, has no hint.',
    ),
});

const outputSchema = z.object({
  summary: z.string(),
  network: z.string(),
  accountResolution: AccountResolutionSchema,
  address: z.string(),
  verdict: z.enum(['active', 'not_active', 'cannot_verify']),
  checks: z.array(CheckSchema),
  account: z.object({
    balanceXym: z.string(),
    rawBalance: z.string(),
    importance: z.string(),
    importanceHeight: z.number(),
    accountType: z.object({ code: z.number(), name: z.string() }),
    keys: z.object({
      linked: nullable(z.string(), 'Linked (remote) public key; null when not registered.'),
      vrf: nullable(z.string(), 'VRF public key; null when not registered.'),
      node: nullable(z.string(), 'Node public key the account delegated to; null when not set.'),
    }),
  }),
  node: z.object({
    configuredNodePublicKey: nullable(
      z.string(),
      'nodePublicKey reported by the configured node; null when the node does not report one.',
    ),
    unlockedCount: nullable(
      z.number(),
      'Delegated harvesters unlocked on the configured node; null when /node/unlockedaccount failed.',
    ),
  }),
  recentHarvest: nullable(
    z.object({
      days: z.number(),
      receipts: z
        .number()
        .describe(
          'Harvest fee receipts the account received as harvester: one per block it harvested. Beneficiary-only receipts and blocks whose fee split was not recognised are not counted.',
        ),
      lastHeight: nullable(z.number(), 'Height of the newest harvested block; null when none.'),
      lastTime: nullable(InstantSchema, 'Time of the newest harvested block; null when none.'),
    }),
    'Blocks the account harvested in the recent window (counted by its harvester receipts); null when the account does not exist.',
  ),
  notes: z.array(z.string()),
});

type Output = z.output<typeof outputSchema>;

const CHECK_IDS = [
  'account_exists',
  'balance_in_range',
  'importance_positive',
  'linked_key',
  'vrf_key',
  'node_key',
  'node_key_matches_configured_node',
  'unlocked_on_node',
  'account_type',
  'recent_harvest',
  'delegation_request_found',
] as const;

const VERDICT_TEXT: Record<Output['verdict'], string> = {
  active: 'active',
  not_active: 'not active',
  cannot_verify: 'cannot verify',
};

const NOTES = [
  'The unlocked-harvester list (/node/unlockedaccount) is reported by the node itself and is not backed by chain data.',
  'Only delegation to the configured node (SYMBOL_NODE_URL) can be checked on the node side; delegation to another node is not verified because no other host is contacted.',
  'Importance is recalculated every importanceGrouping blocks; a new or refilled account harvests only after the next recalculation.',
  'The recent-harvest window is converted to a height range with the measured average block time, so its start is approximate.',
];

/**
 * `summaryDetails` replaces the detail of a check in the summary only: there an alias outside the
 * namespace grammar is quoted (domain/quote.ts), while checks[].detail keeps the plain label.
 */
function buildSummary(
  address: string,
  verdict: Output['verdict'],
  checks: readonly DiagnoseCheck[],
  recent: {
    days: number;
    receipts: number;
    lastHeight: number | null;
    lastTime: Instant | null;
  } | null,
  summaryDetails: ReadonlyMap<string, string> = new Map(),
): string {
  const lines = [`delegated harvesting: ${VERDICT_TEXT[verdict]} (${address}).`];
  for (const c of checks) {
    if (c.status === 'fail' || c.status === 'warn')
      lines.push(`- ${c.id} ${c.status}: ${summaryDetails.get(c.id) ?? c.detail}`);
  }
  if (verdict === 'cannot_verify') {
    const unknown = checks.filter((c) => c.status === 'unknown').map((c) => c.id);
    lines.push(`- could not verify: ${unknown.join(', ')}.`);
  }
  // When the check warns about the gap since that block, its line above already says all this.
  const recentOk = checks.some((c) => c.id === 'recent_harvest' && c.status === 'ok');
  if (recentOk && recent?.lastTime) {
    lines.push(
      `- harvested ${formatInteger(recent.receipts)} block${recent.receipts === 1 ? '' : 's'} in the last ${recent.days} day${recent.days === 1 ? '' : 's'}; newest at height ${formatInteger(recent.lastHeight ?? 0)} (${formatInstantText(recent.lastTime)}).`,
    );
  }
  return lines.join('\n');
}

async function fetchUnlockedKeys(ctx: AppContext): Promise<string[] | null> {
  try {
    const unlocked = await ctx.rest.get('/node/unlockedaccount', UnlockedAccountSchema);
    return unlocked.unlockedAccount.map((k) => k.toUpperCase());
  } catch (err) {
    if (err instanceof RestError) return null;
    throw err;
  }
}

interface RecentHarvest {
  /** Harvester-share receipts addressed to the account: one per block it harvested. */
  readonly receipts: number;
  /** Blocks in which the account got harvest fees whose share split was not recognised. */
  readonly unrecognisedBlocks: number;
  readonly lastHeight: number | null;
  readonly lastTime: Date | null;
  /** The chance of a gap as long as the one since the newest block (harvestGapChance). */
  readonly gapChance: number;
  readonly truncated: boolean;
}

/**
 * Counts the blocks the account harvested in the window: the HarvestFee receipts of the network
 * currency addressed to it that the share pattern marks as the harvester's, one per block
 * (classified and counted by aggregateHarvestIncome, as symbol_harvesting_income does).
 * Beneficiary receipts are left out: they do not show that the account harvested (they come from
 * blocks others harvested or, when the account is its own node's beneficiary, repeat a block its
 * harvester receipt already counts). Blocks whose split was not recognised are counted apart,
 * never as harvested.
 */
async function countRecentHarvests(
  ctx: AppContext,
  base32: string,
  addressHex: string,
  fromHeight: number,
  toHeight: number,
  options: {
    currencyMosaicId: string;
    shares: HarvestShares;
    epochAdjustmentSeconds: number;
  },
): Promise<RecentHarvest> {
  const harvestFeeType = receiptTypeCode('HarvestFee');
  const statements: TransactionStatementInfo[] = [];
  let truncated = true;
  for (let pageNumber = 1; pageNumber <= MAX_RECENT_HARVEST_PAGES; pageNumber++) {
    const params = new URLSearchParams({
      receiptType: String(harvestFeeType),
      targetAddress: base32,
      fromHeight: String(fromHeight),
      toHeight: String(toHeight),
      pageSize: String(STATEMENT_PAGE_SIZE),
      order: 'desc',
      pageNumber: String(pageNumber),
    });
    const page = await ctx.rest.get(
      `/statements/transaction?${params.toString()}`,
      TransactionStatementPageSchema,
    );
    statements.push(...page.data);
    if (page.data.length < STATEMENT_PAGE_SIZE) {
      truncated = false;
      break;
    }
  }
  const { rows, totals } = aggregateHarvestIncome(statements, {
    targetAddressHex: addressHex,
    currencyMosaicId: options.currencyMosaicId,
    harvestFeeType,
    shares: options.shares,
    epochAdjustmentSeconds: options.epochAdjustmentSeconds,
  });
  // rows are sorted by height, so the last harvester row is the newest harvested block.
  const newest = rows.filter((row) => row.kind === 'harvester').at(-1);
  // A block whose split was not recognised may be the account's own, so it ends the gap as well.
  const newestPossible = rows
    .filter((row) => row.kind !== 'beneficiary' && !row.networkShare)
    .at(-1);
  return {
    receipts: totals.harvester.receipts,
    unrecognisedBlocks: totals.blocksUnrecognised,
    lastHeight: newest?.height ?? null,
    lastTime: newest?.time ?? null,
    gapChance: harvestGapChance({
      // Cut off at the page limit, what was read starts at the oldest receipt.
      fromHeight: truncated ? (rows[0]?.height ?? fromHeight) : fromHeight,
      toHeight,
      lastHeight: newestPossible?.height ?? fromHeight,
      blocks: totals.harvester.receipts,
    }),
    truncated,
  };
}

interface DelegationRequest {
  readonly height: number | null;
  readonly timestamp: number | null;
  readonly inspected: number;
}

/**
 * Newest top-level transfer from the account to the configured node's transport-key address
 * whose message starts with the persistent delegation marker (see domain/message.ts for the
 * catapult rule this mirrors). Embedded transfers are not searched (`embedded` stays false).
 */
async function findDelegationRequest(
  ctx: AppContext,
  signerPublicKey: string,
  recipientAddress: string,
): Promise<DelegationRequest> {
  const transfer = parseTransactionType('Transfer');
  if (!transfer) throw new Error('Transfer type missing from the transaction type table');
  const params = new URLSearchParams({
    signerPublicKey,
    recipientAddress,
    type: String(transfer.code),
    pageSize: String(DELEGATION_REQUEST_PAGE_SIZE),
    order: 'desc',
    pageNumber: '1',
  });
  let page: TransactionPage;
  try {
    page = await ctx.rest.get(
      `/transactions/confirmed?${params.toString()}`,
      TransactionPageSchema,
    );
  } catch (err) {
    // The query carries the account's on-chain public key: the node returned it for the address,
    // so it is public, and it is the same request as for an address argument. An error still
    // quotes no 64-hex account value in full (DESIGN-BRIEF §7), so the key is masked there.
    if (err instanceof RestError) {
      const masked = (value: string) =>
        value.split(signerPublicKey).join(maskIdentifier(signerPublicKey));
      throw new RestError(err.kind, masked(err.message), masked(err.path), err.status);
    }
    throw err;
  }
  const found = page.data.find((info) => isPersistentDelegationMessage(info.transaction.message));
  return {
    height: found?.meta.height !== undefined ? parseHeight(found.meta.height) : null,
    timestamp: found?.meta.timestamp !== undefined ? Number(found.meta.timestamp) : null,
    inspected: page.data.length,
  };
}

export const delegationDiagnoseTool = defineTool({
  name: 'symbol_delegation_diagnose',
  title: 'Symbol delegated harvesting diagnosis',
  description:
    "Diagnose whether an account's delegated harvesting is active and, if not, where it stops. For the harvesters unlocked on the configured node and how that list changed, use symbol_harvesting_status; for the rewards the account earned, symbol_harvesting_income. The checks: account exists, balance within minHarvesterBalance/maxHarvesterBalance, importance above zero (or blocks until the next recalculation), linked/VRF/node keys registered, node key equal to the configured node's nodePublicKey, remote key unlocked on the configured node, account type, harvested blocks in the last N days, and the persistent delegation request transfer to the node. Each check is ok/warn/fail/unknown, with a hint when there is something to do or explain; the verdict is active, not_active or cannot_verify. Node-side checks are possible only when the account delegates to the configured node; no other node is contacted. Read-only.",
  inputSchema,
  outputSchema,
  untrustedText: true,
  run: async (ctx, { account, recentDays, format }, text) => {
    // For a public key, `requested` is the address derived from it: the key stays off the wire.
    const { address: requested, resolution } = await resolveAccountInput(ctx, account);

    const [accountInfo, { properties, currency }, chain, nodeInfo, unlockedKeys] =
      await Promise.all([
        ctx.rest.getOrNull(`/accounts/${requested}`, AccountInfoSchema),
        ctx.getNetworkData(),
        ctx.rest.get('/chain/info', ChainInfoSchema),
        ctx.rest.get('/node/info', NodeInfoSchema),
        fetchUnlockedKeys(ctx),
      ]);
    const currentHeight = parseHeight(chain.height);
    const configuredNodeKey = nodeInfo.nodePublicKey?.toUpperCase() ?? null;
    const nodeBlock = {
      configuredNodePublicKey: configuredNodeKey,
      unlockedCount: unlockedKeys === null ? null : unlockedKeys.length,
    };
    const notes = [...NOTES];

    // Harvesting eligibility is defined on chain.harvestingMosaicId (symbol-openapi
    // ChainPropertiesDTO: "Mosaic id used to provide harvesting ability"), not on
    // currencyMosaicId ("Mosaic id used as primary chain currency"). They are the same mosaic on
    // mainnet and testnet, but a network may separate them, and minHarvesterBalance /
    // maxHarvesterBalance are counted in the harvesting mosaic. The property parser requires it
    // (parseHexId: 16 hex digits, or reading /network/properties fails), as
    // symbol_harvesting_status does.
    const harvestingMosaicId = properties.harvestingMosaicId;
    let harvestingDivisibility = currency.divisibility;
    let harvestingAlias: CleanedText | null = currency.alias;
    if (harvestingMosaicId !== currency.mosaicId) {
      const [info, aliases] = await Promise.all([
        ctx.rest.get(`/mosaics/${harvestingMosaicId}`, MosaicInfoSchema),
        ctx.resolveMosaicAliases([harvestingMosaicId]),
      ]);
      harvestingDivisibility = info.mosaic.divisibility;
      harvestingAlias = aliases.get(harvestingMosaicId) ?? null;
    }

    if (accountInfo === null) {
      const address = requested;
      const checks: DiagnoseCheck[] = [
        check({
          id: 'account_exists',
          status: 'fail',
          detail: `No account ${address} exists on ${ctx.network.name} (node ${ctx.rest.host}).`,
          hint: 'Accounts appear on-chain only after their first transaction. Check the identifier and whether you meant mainnet or testnet.',
        }),
        ...unknownChecks(CHECK_IDS.slice(1), 'Not checked: the account does not exist.'),
      ];
      const verdict = deriveVerdict(checks);
      return {
        summary: withResolutionPrefix(buildSummary(address, verdict, checks, null), resolution),
        network: ctx.network.name,
        accountResolution: resolution,
        address,
        verdict,
        checks,
        account: {
          balanceXym: formatAmount(0n, harvestingDivisibility),
          rawBalance: '0',
          importance: '0',
          importanceHeight: 0,
          accountType: { code: 0, name: ACCOUNT_TYPES[0] ?? 'Unlinked' },
          keys: { linked: null, vrf: null, node: null },
        },
        node: nodeBlock,
        recentHarvest: null,
        notes,
      };
    }

    const acct = accountInfo.account;
    const addressHex = acct.address.toUpperCase();
    const address = hexAddressToBase32(addressHex);
    const publicKey =
      acct.publicKey.toUpperCase() === ZERO_KEY ? null : acct.publicKey.toUpperCase();
    const linked = acct.supplementalPublicKeys.linked?.publicKey.toUpperCase() ?? null;
    const vrf = acct.supplementalPublicKeys.vrf?.publicKey.toUpperCase() ?? null;
    const nodeKey = acct.supplementalPublicKeys.node?.publicKey.toUpperCase() ?? null;
    const rawBalance = BigInt(
      acct.mosaics.find((m) => m.id.toUpperCase() === harvestingMosaicId)?.amount ?? '0',
    );
    const harvestingAliasText = text.useOrNull(harvestingAlias);
    const harvestingLabel = harvestingAliasText ?? harvestingMosaicId;
    const amountText = (raw: bigint, unit: string) =>
      `${formatAmount(raw, harvestingDivisibility)} ${unit}`;
    const balanceText = amountText(rawBalance, harvestingLabel);
    const minText = amountText(properties.minHarvesterBalance, harvestingLabel);
    const maxText = amountText(properties.maxHarvesterBalance, harvestingLabel);
    // The same amounts for the summary lines (buildSummary): the alias quoted outside the grammar.
    const summaryUnit = mosaicLabel(harvestingAliasText, harvestingMosaicId);
    const summaryDetails = new Map<string, string>();
    const importance = BigInt(acct.importance);
    const importanceHeight = parseHeight(acct.importanceHeight);
    const checks: DiagnoseCheck[] = [];

    checks.push(
      check({
        id: 'account_exists',
        status: 'ok',
        detail: `Account ${address} exists on ${ctx.network.name}.`,
        hint: 'Read from /accounts/{id} on the configured node.',
      }),
    );

    // 2. balance_in_range (classifyHarvesterBalance: both bounds inclusive)
    const balanceState = classifyHarvesterBalance(
      rawBalance,
      properties.minHarvesterBalance,
      properties.maxHarvesterBalance,
    );
    const balanceOk = balanceState === 'within';
    if (balanceState === 'below') {
      summaryDetails.set(
        'balance_in_range',
        `Balance ${amountText(rawBalance, summaryUnit)} is below minHarvesterBalance ${amountText(properties.minHarvesterBalance, summaryUnit)}.`,
      );
      checks.push(
        check({
          id: 'balance_in_range',
          status: 'fail',
          detail: `Balance ${balanceText} is below minHarvesterBalance ${minText}.`,
          hint: `Hold at least ${minText} on the main account; importance is only assigned to balances at or above that threshold.`,
        }),
      );
    } else if (balanceState === 'above') {
      summaryDetails.set(
        'balance_in_range',
        `Balance ${amountText(rawBalance, summaryUnit)} exceeds maxHarvesterBalance ${amountText(properties.maxHarvesterBalance, summaryUnit)}.`,
      );
      checks.push(
        check({
          id: 'balance_in_range',
          status: 'fail',
          detail: `Balance ${balanceText} exceeds maxHarvesterBalance ${maxText}.`,
          hint: `Accounts above maxHarvesterBalance cannot harvest, and nodes drop them from their unlocked list; move the excess to another account so the balance stays at or below ${maxText}.`,
        }),
      );
    } else {
      checks.push(
        check({
          id: 'balance_in_range',
          status: 'ok',
          detail: `Balance ${balanceText} is within ${minText} to ${maxText} (both inclusive).`,
          hint: `Compared the ${harvestingLabel} balance with chain.minHarvesterBalance and chain.maxHarvesterBalance.`,
        }),
      );
    }

    // 3. importance_positive
    if (importance > 0n) {
      checks.push(
        check({
          id: 'importance_positive',
          status: 'ok',
          detail: `Importance ${formatInteger(importance)} (calculated at height ${formatInteger(importanceHeight)}).`,
          hint: 'Importance above zero means the account is eligible to be selected as a harvester.',
        }),
      );
    } else {
      const remaining = blocksUntilImportanceRecalculation(
        currentHeight,
        properties.importanceGrouping,
      );
      const nextHeight = nextImportanceRecalculationHeight(
        currentHeight,
        properties.importanceGrouping,
      );
      checks.push(
        check({
          id: 'importance_positive',
          status: balanceOk ? 'warn' : 'fail',
          detail: `Importance is zero (importanceHeight ${formatInteger(importanceHeight)}, current height ${formatInteger(currentHeight)}).`,
          hint: balanceOk
            ? `Wait for the next importance recalculation at height ${formatInteger(nextHeight)}, about ${formatInteger(remaining)} blocks away (importanceGrouping ${formatInteger(properties.importanceGrouping)}), then check again.`
            : 'Importance stays zero while the balance is outside the harvesting limits; fix the balance first.',
        }),
      );
    }

    // 4-6. keys
    const keyCheck = (
      id: string,
      key: string | null,
      label: string,
      txName: string,
    ): DiagnoseCheck =>
      hasKey(key)
        ? check({
            id,
            status: 'ok',
            detail: `${label} key ${maskIdentifier(key)} is registered.`,
            hint: `Registered through a ${txName} transaction.`,
          })
        : check({
            id,
            status: 'fail',
            detail: `No ${label} key is registered.`,
            hint: `Register the ${label} key with a ${txName} transaction (wallets do this as part of "activate delegated harvesting").`,
          });
    checks.push(keyCheck('linked_key', linked, 'linked (remote)', 'AccountKeyLink'));
    checks.push(keyCheck('vrf_key', vrf, 'VRF', 'VrfKeyLink'));
    checks.push(keyCheck('node_key', nodeKey, 'node', 'NodeKeyLink'));

    // 7. node_key_matches_configured_node
    let nodeMatch: CheckStatus;
    if (!hasKey(nodeKey)) {
      nodeMatch = 'unknown';
      checks.push(
        check({
          id: 'node_key_matches_configured_node',
          status: 'unknown',
          detail: 'The account has no node key, so the delegation target is unknown.',
          hint: 'Register the node key of the node you delegate to (NodeKeyLink) and re-run.',
        }),
      );
    } else if (configuredNodeKey === null) {
      nodeMatch = 'unknown';
      checks.push(
        check({
          id: 'node_key_matches_configured_node',
          status: 'unknown',
          detail: `${ctx.rest.host} does not report a nodePublicKey in /node/info, so the account's node key cannot be compared.`,
          hint: 'Ask the operator of the configured node; the REST gateway needs the node public key configured to report it.',
        }),
      );
    } else if (sameKey(nodeKey, configuredNodeKey)) {
      nodeMatch = 'ok';
      checks.push(
        check({
          id: 'node_key_matches_configured_node',
          status: 'ok',
          detail: `The account's node key matches the nodePublicKey of ${ctx.rest.host}.`,
          hint: 'The account delegates to the configured node, so node-side checks apply.',
        }),
      );
    } else {
      nodeMatch = 'warn';
      checks.push(
        check({
          id: 'node_key_matches_configured_node',
          status: 'warn',
          detail: `The account's node key ${maskIdentifier(nodeKey)} differs from the nodePublicKey ${maskIdentifier(configuredNodeKey)} of ${ctx.rest.host}: the account delegates to a different node.`,
          hint: 'Node-side checks (unlocked harvester, delegation request) cannot be verified from this server. Point SYMBOL_NODE_URL at the node the account delegates to, or ask that node operator.',
        }),
      );
    }

    // 8. unlocked_on_node
    if (nodeMatch !== 'ok') {
      checks.push(
        check({
          id: 'unlocked_on_node',
          status: 'unknown',
          detail:
            nodeMatch === 'warn'
              ? 'Not checked: the account delegates to a different node than the configured one.'
              : 'Not checked: the delegation target could not be established.',
        }),
      );
    } else if (unlockedKeys === null) {
      checks.push(
        check({
          id: 'unlocked_on_node',
          status: 'unknown',
          detail: `${ctx.rest.host} did not answer /node/unlockedaccount.`,
          hint: 'Retry later or ask the node operator; the rest of the diagnosis does not depend on it.',
        }),
      );
    } else if (hasKey(linked) && unlockedKeys.includes(linked)) {
      checks.push(
        check({
          id: 'unlocked_on_node',
          status: 'ok',
          detail: `The linked key ${maskIdentifier(linked)} is among the ${formatInteger(unlockedKeys.length)} harvesters unlocked on ${ctx.rest.host}.`,
          hint: 'The node has accepted the delegation request and can harvest with this account.',
        }),
      );
    } else {
      checks.push(
        check({
          id: 'unlocked_on_node',
          status: 'fail',
          detail: hasKey(linked)
            ? `The linked key ${maskIdentifier(linked)} is not among the ${formatInteger(unlockedKeys.length)} harvesters unlocked on ${ctx.rest.host}.`
            : `No linked key to look for among the ${formatInteger(unlockedKeys.length)} harvesters unlocked on ${ctx.rest.host}.`,
          hint: 'The node has not activated the delegation: the request may not have been received yet, it must be re-sent after a node restart if the node does not persist delegations, or the node may have no free harvester slot. Ask the node operator.',
        }),
      );
    }

    // 9. account_type
    const accountTypeName = ACCOUNT_TYPES[acct.accountType] ?? 'Unknown';
    checks.push(
      acct.accountType === ACCOUNT_TYPE_MAIN
        ? check({
            id: 'account_type',
            status: 'ok',
            detail: `Account type ${accountTypeName} (${acct.accountType}): a balance-holding account linked to a remote harvester.`,
            hint: 'This is the expected type for a delegating main account.',
          })
        : check({
            id: 'account_type',
            status: 'warn',
            detail: `Account type ${accountTypeName} (${acct.accountType}) is not Main (1).`,
            hint:
              acct.accountType === 2 || acct.accountType === 3
                ? 'This looks like the remote (linked) account; diagnose the main account that holds the balance instead.'
                : 'The account is not linked to a remote harvester yet; the linked-key check explains what is missing.',
          }),
    );

    // 10. recent_harvest
    const blockTime = await ctx.getAverageBlockTime(currentHeight);
    const windowBlocks = Math.ceil((recentDays * MS_PER_DAY) / blockTime.averageBlockTimeMs);
    const fromHeight = Math.max(1, currentHeight - windowBlocks);
    const recent = await countRecentHarvests(ctx, address, addressHex, fromHeight, currentHeight, {
      currencyMosaicId: currency.mosaicId,
      shares: {
        beneficiaryPercentage: properties.harvestBeneficiaryPercentage,
        networkPercentage: properties.harvestNetworkPercentage,
      },
      epochAdjustmentSeconds: properties.epochAdjustmentSeconds,
    });
    const lastTime = recent.lastTime === null ? null : ctx.instant(recent.lastTime);
    const recentHarvest = {
      days: recentDays,
      receipts: recent.receipts,
      lastHeight: recent.lastHeight,
      lastTime,
    };
    if (recent.truncated) {
      notes.push(
        `recentHarvest reads only the newest ${formatInteger(MAX_RECENT_HARVEST_PAGES * STATEMENT_PAGE_SIZE)} statements of the window (blocks in which the account received a harvest fee, as harvester or as beneficiary), so its count is a lower bound.`,
      );
    }
    const failedSoFar = checks.some((c) => c.status === 'fail');
    const daysText = `${recentDays} day${recentDays === 1 ? '' : 's'}`;
    const unrecognised = recent.unrecognisedBlocks;
    const unrecognisedText = `${formatInteger(unrecognised)} block${unrecognised === 1 ? '' : 's'} in which the account received harvest fees with a share split that was not recognised`;
    if (recent.receipts > 0 && recent.lastHeight !== null && lastTime !== null) {
      const harvestedText = `Harvested ${formatInteger(recent.receipts)} block${recent.receipts === 1 ? '' : 's'} in the last ${daysText}`;
      const newestText = `height ${formatInteger(recent.lastHeight)} (${formatInstantText(lastTime)})`;
      const notCountedText = unrecognised > 0 ? ` Not counted: ${unrecognisedText}.` : '';
      if (recent.gapChance < 1 / GAP_WARN_ONE_IN) {
        const gapBlocks = currentHeight - recent.lastHeight;
        const gapTime = approximateDuration((gapBlocks * blockTime.averageBlockTimeMs) / 1000);
        checks.push(
          check({
            id: 'recent_harvest',
            status: 'warn',
            detail: `${harvestedText}, but none since ${newestText}: ${formatInteger(gapBlocks)} blocks${gapTime === null ? '' : `, ${gapTime}`}. At a steady pace the chance of a gap this long is below 1 in ${formatInteger(GAP_WARN_ONE_IN)}.${notCountedText}`,
            hint: failedSoFar
              ? 'An earlier check fails, which explains why the account stopped harvesting; fix that first.'
              : 'The account kept harvesting and then stopped, which chance hardly explains. Check that the node it delegates to is running, in sync and on time (symbol_node_status checks the configured node). A balance or an importance that fell within the window would explain the gap too. The check is ok again once the account harvests.',
          }),
        );
      } else {
        checks.push(
          check({
            id: 'recent_harvest',
            status: 'ok',
            detail: `${harvestedText}; newest at ${newestText}.${notCountedText}`,
            hint: 'Counts the harvest fee receipts addressed to this account as harvester: one per block it harvested. Receipts it got only as beneficiary, and blocks whose fee split was not recognised, are not counted.',
          }),
        );
      }
    } else if (unrecognised > 0) {
      checks.push(
        check({
          id: 'recent_harvest',
          status: 'unknown',
          detail: `No block recognised as harvested by the account in the last ${daysText} (heights ${formatInteger(fromHeight)} to ${formatInteger(currentHeight)}), but there ${unrecognised === 1 ? 'is' : 'are'} ${unrecognisedText}.`,
          hint: `The fee split of those blocks did not match harvestBeneficiaryPercentage (${properties.harvestBeneficiaryPercentage}%) and harvestNetworkPercentage (${properties.harvestNetworkPercentage}%), so it cannot be told whether the account harvested them or was only their beneficiary. symbol_harvesting_income lists these receipts as unknown.`,
        }),
      );
    } else if (failedSoFar) {
      checks.push(
        check({
          id: 'recent_harvest',
          status: 'unknown',
          detail: `No harvested block in the last ${daysText} (heights ${formatInteger(fromHeight)} to ${formatInteger(currentHeight)}); expected while an earlier check fails.`,
        }),
      );
    } else {
      checks.push(
        check({
          id: 'recent_harvest',
          status: 'warn',
          detail: `No harvested block in the last ${daysText} (heights ${formatInteger(fromHeight)} to ${formatInteger(currentHeight)}).`,
          hint: 'Delegation looks active but the account has not been selected recently. Harvesting is probabilistic: a small importance can mean long gaps between blocks. Widen recentDays or compare with symbol_harvesting_income over a longer period.',
        }),
      );
    }

    // 11. delegation_request_found
    if (nodeMatch !== 'ok') {
      checks.push(
        check({
          id: 'delegation_request_found',
          status: 'unknown',
          detail:
            nodeMatch === 'warn'
              ? 'Not checked: only requests addressed to the configured node are searched.'
              : 'Not checked: the configured node key is unknown.',
        }),
      );
    } else if (publicKey === null || configuredNodeKey === null) {
      checks.push(
        check({
          id: 'delegation_request_found',
          status: 'unknown',
          detail: 'Not checked: the account has no public key on chain yet.',
        }),
      );
    } else {
      const nodeAddress = publicKeyToAddress(configuredNodeKey, ctx.network.identifier);
      // The key the node returned for the address, public chain data; never the argument itself.
      const request = await findDelegationRequest(ctx, publicKey, nodeAddress);
      if (request.height !== null && request.timestamp !== null) {
        const when = ctx.instant(
          networkTimestampToDate(request.timestamp, properties.epochAdjustmentSeconds),
        );
        checks.push(
          check({
            id: 'delegation_request_found',
            status: 'ok',
            detail: `Newest persistent delegation request to ${ctx.rest.host} confirmed at height ${formatInteger(request.height)} (${formatInstantText(when)}).`,
            hint: `A transfer from the account to ${nodeAddress} (the address of the node's nodePublicKey) whose message starts with the delegation marker.`,
          }),
        );
      } else if (
        sameKey(publicKey, nodeInfo.publicKey) &&
        checks.some((c) => c.id === 'unlocked_on_node' && c.status === 'ok')
      ) {
        checks.push(
          check({
            id: 'delegation_request_found',
            status: 'ok',
            detail: `No persistent delegation request to ${ctx.rest.host} found, and none is needed: this is the node's own main account (the publicKey of /node/info), and the node has its linked key unlocked.`,
            hint: 'A node harvests for its own main account with the key in its own configuration; only other accounts ask for it with a delegation request.',
          }),
        );
      } else {
        checks.push(
          check({
            id: 'delegation_request_found',
            status: 'warn',
            detail: `No persistent delegation request to ${ctx.rest.host} among the newest ${formatInteger(request.inspected)} transfers from the account to ${nodeAddress}.`,
            hint: 'Only top-level transfers are searched (a request inside an aggregate is not seen). The request may also be older than the searched page, or it may have been sent to another node. If the node has the account unlocked, this is informational.',
          }),
        );
      }
    }

    const verdict = deriveVerdict(checks);
    const shownChecks = stripOkHints(checks, format);

    return {
      summary: withResolutionPrefix(
        buildSummary(address, verdict, checks, recentHarvest, summaryDetails),
        resolution,
      ),
      network: ctx.network.name,
      accountResolution: resolution,
      address,
      verdict,
      checks: shownChecks,
      account: {
        balanceXym: formatAmount(rawBalance, harvestingDivisibility),
        rawBalance: rawBalance.toString(),
        importance: acct.importance,
        importanceHeight,
        accountType: { code: acct.accountType, name: accountTypeName },
        keys: { linked, vrf, node: nodeKey },
      },
      node: nodeBlock,
      recentHarvest,
      notes,
    };
  },
});
