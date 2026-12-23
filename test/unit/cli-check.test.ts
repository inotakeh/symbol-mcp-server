/**
 * The pure half of `symbol-mcp-server check`: how each tool's verdict is re-read as a check
 * status, how the exit code is decided, the --warn-days boundaries, argument parsing, and the text
 * rendering. test/tools/cli_check.test.ts runs the whole check against the fixture node.
 */
import { X509Certificate } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type CheckItemStatus,
  type CheckReport,
  CheckReportSchema,
  DEFAULT_WARN_DAYS,
  decideExit,
  type FinalityView,
  type HarvesterWatchView,
  mapFinality,
  mapHarvesterWatch,
  mapNodeHealth,
  mapVersionDrift,
  mapVotingKeys,
  type NodeHealthView,
  printableItem,
  runCheckWithoutNode,
  type VotingKeysView,
} from '../../src/cli/check.js';
import { formatCheckJson, formatCheckText } from '../../src/cli/format.js';
import { type CliDeps, parseCliArgs, runCli } from '../../src/cli.js';
import { RestError } from '../../src/client/rest.js';
import { REDIRECT_ADVICE } from '../../src/config.js';
import { UNAVAILABLE_NOTE } from '../../src/tools/symbol_finality_participation.js';
import { NOT_SAVED_NOTE_PREFIX, RESTART_NOTE } from '../../src/tools/symbol_harvesting_status.js';
import {
  createFakeFetch,
  jsonResponse,
  mainnetRoutes,
  type RouteHandler,
  TEST_NOW,
} from '../tools/harness.js';

const ADDRESS = 'NCV5HRBSFEGTPNBIUPBVAGWXWXZ43C4TNOQUYUY';

describe('mapNodeHealth', () => {
  const okCheck = {
    id: 'db',
    status: 'ok',
    detail: 'Database service is up.',
    hint: null,
  } as const;
  const chain = { height: 1_000, finalizedHeight: 988 };

  it('reads healthy as ok and shows the finalization lag', () => {
    expect(mapNodeHealth({ verdict: 'healthy', checks: [okCheck], chain })).toEqual({
      status: 'ok',
      detail: 'healthy (finalization lag 12 blocks)',
      hint: null,
    });
    expect(mapNodeHealth({ verdict: 'healthy', checks: [okCheck], chain: null }).detail).toBe(
      'healthy',
    );
  });

  it('reads degraded as warn and passes the hint of the check that is not ok', () => {
    const view: NodeHealthView = {
      verdict: 'degraded',
      checks: [
        okCheck,
        { id: 'clock_skew', status: 'unknown', detail: 'no /node/time.', hint: 'Retry later.' },
      ],
      chain,
    };
    expect(mapNodeHealth(view)).toEqual({
      status: 'warn',
      detail: 'degraded (clock_skew unknown). no /node/time.',
      hint: 'Retry later.',
    });
  });

  it('reads unhealthy as fail and prefers the failing check over an earlier warning', () => {
    const view: NodeHealthView = {
      verdict: 'unhealthy',
      checks: [
        { id: 'storage_consistent', status: 'warn', detail: 'storage off.', hint: 'storage hint' },
        { id: 'clock_skew', status: 'unknown', detail: 'no time.', hint: 'time hint' },
        { id: 'db', status: 'fail', detail: 'Database service is down.', hint: 'db hint' },
        { id: 'api_node', status: 'fail', detail: 'API node is down.', hint: 'api hint' },
      ],
      chain,
    };
    const item = mapNodeHealth(view);
    expect(item.status).toBe('fail');
    expect(item.hint).toBe('db hint');
    expect(item.detail).toBe(
      'unhealthy (storage_consistent warn, clock_skew unknown, db fail, api_node fail). Database service is down.',
    );
  });
});

describe('mapVersionDrift', () => {
  const cases: ReadonlyArray<
    readonly ['ok' | 'behind' | 'far_behind' | 'unknown', CheckItemStatus]
  > = [
    ['ok', 'ok'],
    ['behind', 'warn'],
    ['far_behind', 'fail'],
    ['unknown', 'warn'],
  ];
  it.each(cases)('reads %s as %s', (verdict, status) => {
    expect(mapVersionDrift({ verdict, summary: `version drift: ${verdict}.` }).status).toBe(status);
  });

  it('uses the first summary line as the detail and the advice line as the hint', () => {
    const item = mapVersionDrift({
      verdict: 'behind',
      summary:
        'version drift: BEHIND the majority. node runs 1.0.3.8; majority runs 1.0.4.0.\n- Newer versions are taking over: plan the upgrade.',
    });
    expect(item).toEqual({
      status: 'warn',
      detail: 'BEHIND the majority. node runs 1.0.3.8; majority runs 1.0.4.0.',
      hint: 'Newer versions are taking over: plan the upgrade.',
    });
    expect(mapVersionDrift({ verdict: 'ok', summary: 'version drift: ok. fine.' }).hint).toBeNull();
  });
});

describe('mapHarvesterWatch', () => {
  const notSaved = `${NOT_SAVED_NOTE_PREFIX} could not write /x (EACCES). Check SYMBOL_STATE_DIR.`;
  const view = (over: Partial<HarvesterWatchView>): HarvesterWatchView => ({
    summary: '15 unlocked harvesters on node.test:3001 (was 16 on t): +0 -1. Snapshot saved.',
    comparison: { deltaCount: -1 },
    saved: true,
    notes: ['first note', RESTART_NOTE],
    ...over,
  });

  it('warns when the count dropped, with the restart note of the tool as the hint', () => {
    const item = mapHarvesterWatch(view({}));
    expect(item.status).toBe('warn');
    expect(item.detail).toContain('+0 -1');
    expect(item.hint).toBe(RESTART_NOTE);
  });

  it('is ok when the count is unchanged or grew, and for a baseline', () => {
    for (const comparison of [{ deltaCount: 0 }, { deltaCount: 3 }, null]) {
      expect(mapHarvesterWatch(view({ comparison }))).toMatchObject({ status: 'ok', hint: null });
    }
  });

  it('warns when the snapshot could not be saved, whatever the delta', () => {
    for (const comparison of [{ deltaCount: 2 }, { deltaCount: -2 }, null]) {
      const item = mapHarvesterWatch(
        view({ comparison, saved: false, notes: [RESTART_NOTE, notSaved] }),
      );
      expect(item).toMatchObject({ status: 'warn', hint: notSaved });
    }
  });
});

describe('mapVotingKeys and --warn-days', () => {
  const KEY = 'B'.repeat(64);
  const warning = `Active voting key ${KEY.slice(0, 8)}… expires at epoch 4059 in about 14 days and no successor key is registered.`;
  const below =
    'Balance 2999999.999999 symbol.xym is below minVoterBalance 3000000.000000; the account cannot vote.';
  const fullWithExpired =
    'All 3 voting key slots are used (1 expired). Unlink an expired key before registering a new one.';
  type Key = VotingKeysView['votingKeys'][number];
  /** The fields of the tool output mapVotingKeys reads: an eligible account with a free slot. */
  const view = (
    votingKeys: readonly Key[],
    warnings: readonly string[],
    over: { eligible?: boolean; slotsFree?: number } = {},
  ): VotingKeysView => ({
    votingKeys,
    constraints: { slotsFree: over.slotsFree ?? 1 },
    eligibility: { eligible: over.eligible ?? true },
    warnings,
  });
  const active = (remainingDays: number, over: Partial<Key> = {}) =>
    ({
      publicKey: KEY,
      status: 'active',
      startEpoch: 3700,
      endEpoch: 4059,
      remainingDays,
      expiresAt: { utc: '2026-10-01T00:00:00.000Z' },
      ...over,
    }) as const;
  const expired = {
    publicKey: 'A'.repeat(64),
    status: 'expired',
    startEpoch: 3340,
    endEpoch: 3699,
  } as const;
  const successor = { ...expired, status: 'future', startEpoch: 4060, endEpoch: 4400 } as const;
  const status = (days: number, warnDays = DEFAULT_WARN_DAYS) =>
    mapVotingKeys(view([expired, active(days)], [warning]), warnDays).status;

  it('warns at exactly warn-days and is ok above it', () => {
    expect(status(14)).toBe('warn');
    expect(status(14.1)).toBe('ok');
    expect(status(15)).toBe('ok');
    expect(status(30, 30)).toBe('warn');
    expect(status(30.1, 30)).toBe('ok');
  });

  it('fails at 3 days or less (the end of the recommended renewal window)', () => {
    expect(status(3.1)).toBe('warn');
    expect(status(3)).toBe('fail');
    expect(status(0)).toBe('fail');
    // A --warn-days below the window leaves no warn band: ok down to 3.1, then fail.
    expect(status(3.1, 1)).toBe('ok');
    expect(status(3, 1)).toBe('fail');
  });

  it('fails when no key is active (expired only, future only, none)', () => {
    const future = { ...expired, status: 'future', startEpoch: 4100, endEpoch: 4400 } as const;
    const none = 'No active voting key is registered for this account.';
    expect(mapVotingKeys(view([expired], [none]), 14)).toEqual({
      status: 'fail',
      detail: 'no active voting key (1 registered: 0 future, 1 expired)',
      hint: none,
    });
    expect(mapVotingKeys(view([expired, future], []), 14)).toMatchObject({
      status: 'fail',
      detail: 'no active voting key (2 registered: 1 future, 1 expired)',
      hint: null,
    });
    expect(mapVotingKeys(view([], [none]), 14).status).toBe('fail');
  });

  it('is ok when a successor key follows without a gap, even inside the last 3 days', () => {
    const item = mapVotingKeys(view([active(2), successor], []), 14);
    expect(item.status).toBe('ok');
    expect(item.detail).toContain('successor registered');
    expect(item.detail).toContain('about 2 days');
    expect(item.hint).toBeNull();
    // One epoch of gap is not a successor.
    const late = { ...successor, startEpoch: 4061 };
    expect(mapVotingKeys(view([active(2), late], []), 14).status).toBe('fail');
  });

  it('judges the active key with the most days left', () => {
    const short = active(2, { publicKey: 'C'.repeat(64), endEpoch: 4010 });
    const item = mapVotingKeys(view([short, active(40)], []), 14);
    expect(item.status).toBe('ok');
    expect(item.detail).toContain(`${KEY.slice(0, 8)}…`);
  });

  it('takes the hint from the tool warning about that key, and has none when the tool is silent', () => {
    const other = 'All 3 voting key slots are used (1 expired).';
    const item = mapVotingKeys(view([active(10)], [other, warning]), 14);
    expect(item).toMatchObject({ status: 'warn', hint: warning });
    expect(item.detail).toBe(
      `active key ${KEY.slice(0, 8)}… expires in about 10 days (epoch 4059, estimated 2026-10-01T00:00:00.000Z)`,
    );
    // The tool warns from 45 days; a larger --warn-days warns earlier, without a tool text.
    expect(mapVotingKeys(view([active(50)], [other]), 60)).toMatchObject({
      status: 'warn',
      hint: null,
    });
  });

  it('fails an account whose balance is below minVoterBalance, with the tool warning as the hint', () => {
    // Far from expiry: ok on the key alone.
    expect(mapVotingKeys(view([active(40)], [below], { eligible: false }), 14)).toEqual({
      status: 'fail',
      detail: `active key ${KEY.slice(0, 8)}… expires in about 40 days (epoch 4059, estimated 2026-10-01T00:00:00.000Z); balance below minVoterBalance, so the account cannot vote`,
      hint: below,
    });
    // Judged before the successor rule: a registered successor does not let it vote.
    const covered = mapVotingKeys(view([active(2), successor], [below], { eligible: false }), 14);
    expect(covered).toMatchObject({ status: 'fail', hint: below });
    expect(covered.detail).toContain('successor registered; balance below minVoterBalance');
    // Without an active key it fails as before, and the detail and hint add the balance.
    const none = 'No active voting key is registered for this account.';
    expect(mapVotingKeys(view([expired], [none, below], { eligible: false }), 14)).toEqual({
      status: 'fail',
      detail:
        'no active voting key (1 registered: 0 future, 1 expired); balance below minVoterBalance, so the account cannot vote',
      hint: `${none} ${below}`,
    });
    // When the key alone would warn or fail, its warning comes first.
    expect(mapVotingKeys(view([active(2)], [warning, below], { eligible: false }), 14).hint).toBe(
      `${warning} ${below}`,
    );
  });

  it('adds the slot warning after the balance and to a missing key, but not after a successor', () => {
    const third = { ...successor, publicKey: 'D'.repeat(64) } as const;
    const gap = { ...third, startEpoch: 4070 } as const;
    const full = { eligible: false, slotsFree: 0 };
    // Cannot vote, the renewal done: nothing to say about slots.
    expect(
      mapVotingKeys(view([expired, active(2), third], [below, fullWithExpired], full), 14),
    ).toMatchObject({ status: 'fail', hint: below });
    // Cannot vote, no successor: the slot warning after the balance warning.
    expect(
      mapVotingKeys(view([expired, active(40), gap], [below, fullWithExpired], full), 14).hint,
    ).toBe(`${below} ${fullWithExpired}`);
    // No active key and no free slot: after the tool's first warning, and after the balance.
    const none =
      'No voting key is active for the current epoch 4004; the next key starts at epoch 4070.';
    const keys = [expired, gap, { ...gap, publicKey: 'E'.repeat(64), startEpoch: 4500 }];
    expect(mapVotingKeys(view(keys, [none, fullWithExpired], { slotsFree: 0 }), 14)).toMatchObject({
      status: 'fail',
      hint: `${none} ${fullWithExpired}`,
    });
    expect(mapVotingKeys(view(keys, [none, below, fullWithExpired], full), 14).hint).toBe(
      `${none} ${below} ${fullWithExpired}`,
    );
  });

  it('keeps the status when every slot is taken and adds the slot warning to a warn or fail hint', () => {
    const third = { ...successor, publicKey: 'D'.repeat(64) } as const;
    // A third key that follows without a gap: the renewal is done, so full slots change nothing.
    expect(
      mapVotingKeys(view([expired, active(2), third], [fullWithExpired], { slotsFree: 0 }), 14),
    ).toMatchObject({ status: 'ok', hint: null });
    // A third key after a gap: warn by the days left, as with a free slot, with both warnings.
    const gap = { ...third, startEpoch: 4070 } as const;
    const warned = mapVotingKeys(
      view([expired, active(10), gap], [warning, fullWithExpired], { slotsFree: 0 }),
      14,
    );
    expect(warned).toEqual({
      ...mapVotingKeys(view([expired, active(10), gap], [warning]), 14),
      hint: `${warning} ${fullWithExpired}`,
    });
    expect(warned.status).toBe('warn');
    // Far from expiry: still ok, and no hint.
    expect(
      mapVotingKeys(view([expired, active(40), gap], [fullWithExpired], { slotsFree: 0 }), 14),
    ).toMatchObject({ status: 'ok', hint: null });
    // A slot warning of the tool is only read when no slot is free.
    expect(mapVotingKeys(view([active(10)], [warning, fullWithExpired]), 14).hint).toBe(warning);
  });
});

describe('mapFinality', () => {
  const view = (
    status: FinalityView['epochs'][number]['status'],
    over: Partial<FinalityView> = {},
  ): FinalityView => ({
    epochs: [{ epoch: 4004, status }],
    warning: null,
    notes: ['first note', UNAVAILABLE_NOTE],
    ...over,
  });
  const cases: ReadonlyArray<readonly [FinalityView['epochs'][number]['status'], CheckItemStatus]> =
    [
      ['participated', 'ok'],
      ['missed', 'warn'],
      ['no_active_key', 'fail'],
      ['unavailable', 'warn'],
    ];
  it.each(cases)('reads %s as %s', (toolStatus, expected) => {
    expect(mapFinality(view(toolStatus)).status).toBe(expected);
  });

  it('describes the epoch and passes the warning of the tool as the hint', () => {
    expect(mapFinality(view('participated', { warning: 'ignored when ok' }))).toEqual({
      status: 'ok',
      detail: 'epoch 4004: participated',
      hint: null,
    });
    const missed = mapFinality({
      epochs: [
        {
          epoch: 4004,
          status: 'missed',
          stages: [
            { stageName: 'prevote', participated: true },
            { stageName: 'precommit', participated: false },
          ],
        },
      ],
      warning: 'The account did not vote in the current epoch.',
      notes: [],
    });
    expect(missed).toEqual({
      status: 'warn',
      detail: 'epoch 4004: missed (signed prevote, not precommit)',
      hint: 'The account did not vote in the current epoch.',
    });
    // A stage split into two message groups arrives as ONE stage from the tool.
    const stages = [
      { stageName: 'prevote', participated: true },
      { stageName: 'precommit', participated: true },
    ];
    expect(
      mapFinality({
        epochs: [{ epoch: 4027, status: 'participated', stages }],
        warning: null,
        notes: [],
      }),
    ).toEqual({
      status: 'ok',
      detail: 'epoch 4027: participated (signed prevote and precommit)',
      hint: null,
    });
    const none = stages.map((s) => ({ ...s, participated: false }));
    expect(
      mapFinality({
        epochs: [{ epoch: 4027, status: 'missed', stages: none }],
        warning: 'w',
        notes: [],
      }).detail,
    ).toBe('epoch 4027: missed (signed no stage (not prevote, not precommit))');
    expect(mapFinality(view('no_active_key', { warning: 'no key' }))).toEqual({
      status: 'fail',
      detail: 'epoch 4004: no active key',
      hint: 'no key',
    });
  });

  it('explains unavailable with the note of the tool', () => {
    expect(mapFinality(view('unavailable'))).toEqual({
      status: 'warn',
      detail: 'epoch 4004: proof unavailable',
      hint: UNAVAILABLE_NOTE,
    });
    expect(mapFinality({ epochs: [], warning: null, notes: [] }).status).toBe('warn');
  });
});

describe('decideExit', () => {
  const of = (...statuses: CheckItemStatus[]) => statuses.map((status) => ({ status }));

  it('is 0 when everything is ok or skipped', () => {
    expect(decideExit(of('ok', 'ok', 'skip', 'skip', 'skip'))).toEqual({
      verdict: 'ok',
      exitCode: 0,
    });
    expect(decideExit(of('skip'))).toEqual({ verdict: 'ok', exitCode: 0 });
  });
  it('is 1 with a warning and no failure', () => {
    expect(decideExit(of('ok', 'warn', 'skip'))).toEqual({ verdict: 'warn', exitCode: 1 });
  });
  it('is 2 as soon as one item fails', () => {
    expect(decideExit(of('warn', 'fail', 'ok'))).toEqual({ verdict: 'fail', exitCode: 2 });
  });
  it('is at best a warning when the time limit cut the run short', () => {
    expect(decideExit(of('ok', 'skip', 'skip'), { timedOut: true })).toEqual({
      verdict: 'warn',
      exitCode: 1,
    });
    expect(decideExit(of('fail', 'skip'), { timedOut: true }).exitCode).toBe(2);
  });
  it('is 3 when the node could not be reached by any item that ran', () => {
    expect(decideExit(of('fail', 'fail', 'skip'), { nodeUnreachable: true })).toEqual({
      verdict: 'error',
      exitCode: 3,
    });
  });
});

describe('parseCliArgs: check', () => {
  const options = (argv: string[]) => {
    const cli = parseCliArgs(['check', ...argv]);
    if (cli.mode !== 'check') throw new Error(`expected check, got ${JSON.stringify(cli)}`);
    return cli.options;
  };
  const usage = (argv: string[]) => {
    const cli = parseCliArgs(['check', ...argv]);
    if (cli.mode !== 'check_usage') throw new Error(`expected usage, got ${JSON.stringify(cli)}`);
    return cli.message;
  };

  it('has defaults', () => {
    expect(options([])).toEqual({
      account: null,
      warnDays: 14,
      certPaths: [],
      certWarnDays: 30,
      format: 'text',
      quiet: false,
    });
  });

  it('accepts --flag value and --flag=value, in any order', () => {
    expect(
      options(['--quiet', '--account', ADDRESS, '--warn-days', '30', '--format', 'json']),
    ).toEqual({
      account: ADDRESS,
      warnDays: 30,
      certPaths: [],
      certWarnDays: 30,
      format: 'json',
      quiet: true,
    });
    expect(options([`--account=${ADDRESS}`, '--warn-days=1', '--format=text'])).toEqual({
      account: ADDRESS,
      warnDays: 1,
      certPaths: [],
      certWarnDays: 30,
      format: 'text',
      quiet: false,
    });
    expect(options(['--warn-days', '120']).warnDays).toBe(120);
  });

  it('accepts a public key and a namespace name as the account', () => {
    expect(options(['--account', 'A'.repeat(64)]).account).toBe('A'.repeat(64));
    expect(options(['--account', 'alice.pay']).account).toBe('alice.pay');
  });

  it('rejects --warn-days outside 1 to 120 or not a whole number', () => {
    for (const bad of ['0', '121', '14.5', '1e1', '-3', 'ten', '0x10', ' 14']) {
      expect(usage(['--warn-days', bad])).toContain('--warn-days must be a whole number');
    }
  });

  it('rejects an unknown format, flag, positional argument and account', () => {
    expect(usage(['--format', 'yaml'])).toContain('--format must be text or json');
    expect(usage(['--node-url', 'https://x'])).toContain('unknown argument "--node-url"');
    expect(usage(['now'])).toContain('unknown argument "now"');
    expect(usage(['--account', 'Not An Account'])).toContain('not a valid Symbol account');
    // A long invalid value is masked, the same way tool errors do it.
    expect(usage(['--account', `${'Z'.repeat(64)}`])).not.toContain('Z'.repeat(9));
  });

  it('rejects a missing value, a repeated flag and a value on --quiet', () => {
    expect(usage(['--account'])).toContain('--account needs a value');
    expect(usage(['--account', '--quiet'])).toContain('--account needs a value');
    expect(usage(['--warn-days='])).toContain('--warn-days needs a value');
    expect(usage(['--format', 'json', '--format=text'])).toContain('more than once');
    expect(usage(['--quiet=1'])).toContain('--quiet takes no value');
  });

  it('collects --cert in the order given, as --cert path or --cert=path', () => {
    expect(
      options(['--cert', 'a.crt', '--cert=dir/b.crt', '--quiet', '--cert', '/abs/c.crt']).certPaths,
    ).toEqual(['a.crt', 'dir/b.crt', '/abs/c.crt']);
    expect(options(['--cert', 'a.crt']).certWarnDays).toBe(30);
  });

  it('takes --cert-warn-days as a whole number of 1 or more, apart from --warn-days', () => {
    expect(options(['--cert-warn-days', '45']).certWarnDays).toBe(45);
    expect(options(['--cert-warn-days=1']).certWarnDays).toBe(1);
    expect(options(['--cert-warn-days', '3650']).certWarnDays).toBe(3650);
    expect(options(['--warn-days', '20', '--cert-warn-days', '60'])).toMatchObject({
      warnDays: 20,
      certWarnDays: 60,
    });
    for (const bad of ['0', '-1', '1.5', '1e2', 'thirty', ' 30', '0x1e', '9'.repeat(30)]) {
      expect(usage(['--cert-warn-days', bad])).toContain(
        '--cert-warn-days must be a whole number, 1 or more (default 30)',
      );
    }
    expect(usage(['--cert-warn-days', '30', '--cert-warn-days=31'])).toContain('more than once');
  });

  it('rejects a --cert without a value and the same file given twice', () => {
    expect(usage(['--cert'])).toContain('--cert needs a value, e.g. --cert <path>');
    expect(usage(['--cert', '--quiet'])).toContain('--cert needs a value');
    expect(usage(['--cert='])).toContain('--cert needs a value');
    expect(usage(['--cert', 'a.crt', '--cert', 'a.crt'])).toContain(
      '--cert "a.crt" was given more than once',
    );
    // The same file written another way, relative or absolute.
    expect(usage(['--cert', 'a.crt', '--cert=./dir/../a.crt'])).toContain('more than once');
    expect(usage(['--cert', 'a.crt', '--cert', join(process.cwd(), 'a.crt')])).toContain(
      'more than once',
    );
    // An unknown flag names the two new options too.
    expect(usage(['--certs', 'a.crt'])).toContain('--cert, --cert-warn-days');
  });

  it('shows the general help for check --help', () => {
    expect(parseCliArgs(['check', '--help'])).toEqual({ mode: 'help' });
    expect(parseCliArgs(['check', '--quiet', '-h'])).toEqual({ mode: 'help' });
  });
});

describe('runCli check', () => {
  afterEach(() => vi.unstubAllGlobals());

  function deps(over: Partial<CliDeps> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const cliDeps: CliDeps = {
      env: { SYMBOL_NODE_URL: 'https://node.test:3001' },
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
      serve: vi.fn(async () => {}),
      version: '0.0.0-test',
      now: () => TEST_NOW,
      ...over,
    };
    return { cliDeps, out, err };
  }

  it('exits 3 on a usage error with a two-line hint, before any request', async () => {
    const fake = createFakeFetch(mainnetRoutes());
    vi.stubGlobal('fetch', fake.fetch);
    const { cliDeps, out, err } = deps();
    expect(await runCli(['check', '--warn-days', '0'], cliDeps)).toBe(3);
    expect(out).toEqual([]);
    expect(err).toHaveLength(1);
    expect(err[0]?.split('\n')).toHaveLength(2);
    expect(err[0]).toContain('symbol-mcp-server check: --warn-days must be');
    expect(err[0]).toContain('--help');
    expect(fake.requests).toEqual([]);
  });

  it('exits 3 on a configuration error and when the node cannot be reached', async () => {
    const fake = createFakeFetch(mainnetRoutes());
    vi.stubGlobal('fetch', fake.fetch);
    const missing = deps({ env: {} });
    expect(await runCli(['check'], missing.cliDeps)).toBe(3);
    expect(missing.out).toEqual([]);
    expect(missing.err.join('\n')).toContain('SYMBOL_NODE_URL is required');
    expect(fake.requests).toEqual([]);

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const down = deps();
    expect(await runCli(['check', '--format', 'json'], down.cliDeps)).toBe(3);
    expect(down.out).toEqual([]);
    expect(down.err).toHaveLength(1);
    expect(down.err[0]?.split('\n')).toHaveLength(2);
    expect(down.err[0]).toContain('could not read /node/info from node.test:3001 (unreachable)');
  });

  it('prints nothing with --quiet when the exit code is 0', async () => {
    vi.stubGlobal('fetch', createFakeFetch(mainnetRoutes()).fetch);
    const quiet = deps();
    expect(await runCli(['check', '--quiet'], quiet.cliDeps)).toBe(0);
    expect(quiet.out).toEqual([]);
    expect(quiet.err).toEqual([]);

    const loud = deps();
    expect(await runCli(['check'], loud.cliDeps)).toBe(0);
    expect(loud.out.join('')).toMatch(/^symbol check: OK \(node\.test:3001, mainnet, /);
  });

  it('reads the --cert files and fails the certificate item for one that is missing', async () => {
    const fake = createFakeFetch(mainnetRoutes());
    vi.stubGlobal('fetch', fake.fetch);
    const missing = join(dirname(fileURLToPath(import.meta.url)), 'no-such-certificate.crt');
    const { cliDeps, out, err } = deps();
    expect(await runCli(['check', '--quiet', '--cert', missing], cliDeps)).toBe(2);
    const lines = out.join('').split('\n');
    expect(lines[0]).toMatch(/^symbol check: FAIL /);
    expect(lines.slice(-3)).toEqual([
      `[fail] certificate: fail (${missing}: cannot be read (ENOENT))`,
      `  ${missing}: fail, cannot be read (ENOENT)`,
      '',
    ]);
    expect(err).toEqual([]);
    // The file is read on this machine: the requests are those of a run without --cert.
    const without = createFakeFetch(mainnetRoutes());
    vi.stubGlobal('fetch', without.fetch);
    expect(await runCli(['check'], deps().cliDeps)).toBe(0);
    expect(fake.requests.map((u) => u.href)).toEqual(without.requests.map((u) => u.href));
  });

  it('passes --cert-warn-days from the command line to the certificate item', async () => {
    // A synthetic certificate (test/fixtures/cert/README.md) that expires at the end of 2099.
    const cert = join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      'fixtures',
      'cert',
      'node-a.crt',
    );
    const notAfter = new Date('2099-12-31T23:59:59.000Z').getTime();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 45 days before notAfter: ok at the default 30, warn at 60 and at 46.
      vi.setSystemTime(notAfter - 45 * 86_400_000);
      const run = async (...extra: string[]) => {
        vi.stubGlobal('fetch', createFakeFetch(mainnetRoutes()).fetch);
        const { cliDeps, out } = deps({ now: () => new Date() });
        await runCli(['check', '--cert', cert, ...extra], cliDeps);
        return out.join('').split('\n');
      };
      expect(await run()).toContain(
        '[ok] certificate: ok (1 file, expires 2099-12-31, 45 days left)',
      );
      expect(await run('--cert-warn-days', '60')).toContain(
        '[warn] certificate: warn (1 file, expires 2099-12-31, 45 days left)',
      );
      expect(await run('--cert-warn-days=46', '--format', 'json')).toContain(
        '      "detail": "warn (1 file, expires 2099-12-31, 45 days left)",',
      );
      expect(await run('--cert-warn-days=45', '--format', 'json')).toContain(
        '      "detail": "ok (1 file, expires 2099-12-31, 45 days left)",',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('exits 3 for the same --cert twice, before any request', async () => {
    const fake = createFakeFetch(mainnetRoutes());
    vi.stubGlobal('fetch', fake.fetch);
    const { cliDeps, out, err } = deps();
    expect(await runCli(['check', '--cert', 'a.crt', '--cert', 'a.crt'], cliDeps)).toBe(3);
    expect(out).toEqual([]);
    expect(err[0]).toContain('symbol-mcp-server check: --cert "a.crt" was given more than once');
    expect(fake.requests).toEqual([]);
  });

  it('still prints with --quiet when the exit code is not 0', async () => {
    const routes = {
      ...mainnetRoutes(),
      'GET /node/time': () => jsonResponse({ message: 'unavailable' }, 503),
    };
    vi.stubGlobal('fetch', createFakeFetch(routes).fetch);
    const { cliDeps, out } = deps();
    expect(await runCli(['check', '--quiet'], cliDeps)).toBe(1);
    expect(out.join('')).toMatch(/^symbol check: WARN /);
  });

  describe('when /node/info cannot be read at start-up', () => {
    // A synthetic certificate (test/fixtures/cert/README.md) that expires at the end of 2099.
    const here = dirname(fileURLToPath(import.meta.url));
    const nodeA = join(here, '..', 'fixtures', 'cert', 'node-a.crt');
    const missing = join(here, 'no-such-certificate.crt');
    const NOT_AFTER = '2099-12-31T23:59:59.000Z';
    const A_DAYS = Math.floor((new Date(NOT_AFTER).getTime() - TEST_NOW.getTime()) / 86_400_000);
    const fingerprint = () => new X509Certificate(readFileSync(nodeA)).fingerprint256;

    const HEAD = 'symbol check: ERROR (node.test:3001, unknown, 2026-09-10T03:05:00.000Z)';
    const SKIP = '/node/info could not be read at start-up, so this check did not run';
    // The five items that ask the node, in the order of the report.
    const NODE_ITEMS = [
      'node_health',
      'version_drift',
      'harvester_watch',
      'voting_key_status',
      'finality_participation',
    ] as const;
    const skippedItems = NODE_ITEMS.map((id) => ({ id, status: 'skip', detail: SKIP, hint: null }));
    const skippedLines = NODE_ITEMS.map((id) => `[skip] ${id}: ${SKIP}`);
    const NO_CERT =
      'no --cert given; pass --cert <path> for each copy of the node certificate to check its expiry';
    const ADVICE =
      'Verify SYMBOL_NODE_URL (scheme, host, and port: 3000 for http, 3001 for https) and that the node is up and reachable from this machine.';

    const noAnswer: RouteHandler = () => {
      throw new TypeError('fetch failed');
    };
    /** How the one request of start-up fails: the answer, its cause on stderr, the advice. */
    const FAILURES: Array<[string, RouteHandler, string, string]> = [
      ['no answer', noAnswer, 'unreachable', ADVICE],
      [
        'a timeout',
        () => {
          throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        },
        'timeout',
        ADVICE,
      ],
      [
        'HTTP 503',
        () => jsonResponse({ code: 'ServiceUnavailable', message: 'down' }, 503),
        'http 503',
        ADVICE,
      ],
      [
        'a redirect',
        () =>
          new Response(null, {
            status: 308,
            headers: { location: 'https://elsewhere.example/node/info' },
          }),
        'redirect 308',
        `Redirects are never followed. ${REDIRECT_ADVICE}`,
      ],
      ['an unexpected body', () => jsonResponse({ unexpected: true }), 'invalid_response', ADVICE],
      ['HTTP 404', () => new Response('not here', { status: 404 }), 'not_found 404', ADVICE],
    ];

    function startFailing(route: RouteHandler) {
      const fake = createFakeFetch({ ...mainnetRoutes(), 'GET /node/info': route });
      vi.stubGlobal('fetch', fake.fetch);
      return fake;
    }

    it.each(FAILURES)(
      'judges the --cert files and exits 3 when /node/info gets %s',
      async (_answer, route, cause, advice) => {
        const fake = startFailing(route);
        const { cliDeps, out, err } = deps();
        expect(await runCli(['check', '--cert', nodeA], cliDeps)).toBe(3);
        expect(out).toEqual([
          [
            HEAD,
            ...skippedLines,
            `[ok] certificate: ok (1 file, expires 2099-12-31, ${A_DAYS} days left)`,
            `  ${nodeA}: ok, expires ${NOT_AFTER}, ${A_DAYS} days left, sha256 ${fingerprint()}`,
            '',
          ].join('\n'),
        ]);
        expect(err).toEqual([
          `symbol-mcp-server check: could not read /node/info from node.test:3001 (${cause}), so no check of the node could be made.\n${advice}`,
        ]);
        // Where a redirect points is the node's text: it is in neither stream.
        expect(`${out.join('')}${err.join('\n')}`).not.toMatch(/elsewhere/);
        // The one request of start-up, and no other.
        expect(fake.requests.map((u) => `${u.host}${u.pathname}`)).toEqual([
          'node.test:3001/node/info',
        ]);
      },
    );

    it('prints the report as JSON of the usual shape, with the time zone and the account cut short', async () => {
      const fake = startFailing(noAnswer);
      // The network is what the node says, not what SYMBOL_NETWORK expects; and the host is the
      // one of SYMBOL_NODE_URL, the only one asked.
      const { cliDeps, out } = deps({
        env: {
          SYMBOL_NODE_URL: 'https://node.test:3001',
          SYMBOL_NETWORK: 'mainnet',
          SYMBOL_TIMEZONE: 'Asia/Tokyo',
          SYMBOL_REFERENCE_NODES: 'https://reference.test:3001',
        },
      });
      const argv = ['check', '--format', 'json', '--account', ADDRESS, '--warn-days', '21'];
      expect(await runCli([...argv, '--cert', nodeA, '--cert', missing], cliDeps)).toBe(3);
      expect(fake.requests.map((u) => u.host)).toEqual(['node.test:3001']);
      const parsed = JSON.parse(out.join(''));
      expect(CheckReportSchema.parse(parsed)).toEqual(parsed);
      expect(Object.keys(parsed)).toEqual([
        'verdict',
        'exitCode',
        'node',
        'checkedAt',
        'checks',
        'warnDays',
        'account',
      ]);
      const itemKeys = ['id', 'status', 'detail', 'hint'];
      expect(parsed.checks.map((item: object) => Object.keys(item))).toEqual([
        ...NODE_ITEMS.map(() => itemKeys),
        [...itemKeys, 'files'],
      ]);
      expect(parsed).toEqual({
        verdict: 'error',
        exitCode: 3,
        node: { host: 'node.test:3001', network: 'unknown' },
        checkedAt: { utc: '2026-09-10T03:05:00.000Z', local: '2026-09-10T12:05:00+09:00' },
        checks: [
          ...skippedItems,
          {
            id: 'certificate',
            status: 'fail',
            detail: `fail (${missing}: cannot be read (ENOENT))`,
            hint: null,
            files: [
              {
                path: nodeA,
                status: 'ok',
                notAfter: NOT_AFTER,
                daysLeft: A_DAYS,
                fingerprint256: fingerprint(),
                commonName: 'test-node-a',
                reason: null,
              },
              {
                path: missing,
                status: 'fail',
                notAfter: null,
                daysLeft: null,
                fingerprint256: null,
                commonName: null,
                reason: 'cannot be read (ENOENT)',
              },
            ],
          },
        ],
        warnDays: 21,
        account: 'NCV5HRBS…',
      });
    });

    it('prints the report with --quiet too, and a missing file fails the item at exit code 3', async () => {
      startFailing(noAnswer);
      const { cliDeps, out } = deps();
      expect(await runCli(['check', '--quiet', '--cert', missing], cliDeps)).toBe(3);
      expect(out.join('').split('\n')).toEqual([
        HEAD,
        ...skippedLines,
        `[fail] certificate: fail (${missing}: cannot be read (ENOENT))`,
        `  ${missing}: fail, cannot be read (ENOENT)`,
        '',
      ]);
    });

    it('never prints a 64-character hex --account', async () => {
      startFailing(noAnswer);
      const pasted = 'DEADBEEF'.repeat(8);
      const { cliDeps, out, err } = deps();
      const argv = ['check', '--format', 'json', '--account', pasted, '--cert', nodeA];
      expect(await runCli(argv, cliDeps)).toBe(3);
      expect(JSON.parse(out.join('')).account).toBe('DEADBEEF…');
      expect(`${out.join('')}${err.join('\n')}`).not.toContain(pasted);
    });

    it('counts the days left and checkedAt from one reading of the clock', async () => {
      startFailing(noAnswer);
      // 1 ms after "7 days before notAfter": 6 whole days are left, which fails.
      const now = vi.fn(() => new Date(new Date(NOT_AFTER).getTime() - 7 * 86_400_000 + 1));
      const { cliDeps, out } = deps({ now });
      expect(await runCli(['check', '--format', 'json', '--cert', nodeA], cliDeps)).toBe(3);
      const parsed = JSON.parse(out.join(''));
      expect(parsed.checkedAt).toEqual({ utc: '2099-12-24T23:59:59.001Z' });
      expect(parsed.checks[5]).toMatchObject({
        status: 'fail',
        detail: 'fail (1 file, expires 2099-12-31, 6 days left)',
        files: [{ status: 'fail', daysLeft: 6 }],
      });
      expect(now).toHaveBeenCalledTimes(1);
    });

    it('judges the days left with --cert-warn-days, apart from --warn-days, and a warning keeps exit code 3', async () => {
      startFailing(noAnswer);
      // 45 days before notAfter: ok at the default 30, warn at 60.
      const now = () => new Date(new Date(NOT_AFTER).getTime() - 45 * 86_400_000);
      const run = async (...extra: string[]) => {
        const { cliDeps, out } = deps({ now });
        expect(await runCli(['check', '--cert', nodeA, ...extra], cliDeps)).toBe(3);
        return out.join('').split('\n');
      };
      expect(await run('--warn-days', '120')).toContain(
        '[ok] certificate: ok (1 file, expires 2099-12-31, 45 days left)',
      );
      const warned = await run('--cert-warn-days', '60');
      expect(warned[0]).toMatch(/^symbol check: ERROR /);
      expect(warned).toContain(
        '[warn] certificate: warn (1 file, expires 2099-12-31, 45 days left)',
      );
    });

    it('writes the cause to stderr before the report', async () => {
      startFailing(noAnswer);
      const seen: string[] = [];
      const { cliDeps } = deps({
        stdout: () => seen.push('stdout'),
        stderr: () => seen.push('stderr'),
      });
      expect(await runCli(['check', '--cert', nodeA], cliDeps)).toBe(3);
      expect(seen).toEqual(['stderr', 'stdout']);
    });

    it('names the node on stderr as the report does, also for a URL that only trimming cleans', async () => {
      startFailing(noAnswer);
      // An ideographic space after the URL: the configuration accepts it, a URL parser does not.
      const pasted = `https://node.test:3001${String.fromCodePoint(0x3000)}`;
      const { cliDeps, out, err } = deps({ env: { SYMBOL_NODE_URL: pasted } });
      expect(await runCli(['check', '--cert', nodeA], cliDeps)).toBe(3);
      expect(out.join('').split('\n')[0]).toBe(HEAD);
      expect(err).toEqual([
        `symbol-mcp-server check: could not read /node/info from node.test:3001 (unreachable), so no check of the node could be made.\n${ADVICE}`,
      ]);
    });

    it('reports an exception while the files are judged as an unexpected error, after the cause', async () => {
      startFailing(noAnswer);
      const { cliDeps, out, err } = deps({
        now: () => {
          throw new Error('the clock failed');
        },
      });
      expect(await runCli(['check', '--cert', nodeA], cliDeps)).toBe(3);
      expect(out).toEqual([]);
      expect(err).toEqual([
        `symbol-mcp-server check: could not read /node/info from node.test:3001 (unreachable), so no check of the node could be made.\n${ADVICE}`,
        'symbol-mcp-server check: unexpected error: the clock failed',
      ]);
    });

    it.each(FAILURES)(
      'without --cert prints nothing on stdout and says that nothing was checked, when /node/info gets %s',
      async (_answer, route, cause, advice) => {
        const fake = startFailing(route);
        const { cliDeps, out, err } = deps();
        expect(await runCli(['check'], cliDeps)).toBe(3);
        expect(out).toEqual([]);
        expect(err).toEqual([
          `symbol-mcp-server check: could not read /node/info from node.test:3001 (${cause}), so nothing was checked.\n${advice}`,
        ]);
        expect(fake.requests).toHaveLength(1);
      },
    );

    it('prints nothing on stdout for a configuration error, with --cert too', async () => {
      const fake = createFakeFetch(mainnetRoutes());
      vi.stubGlobal('fetch', fake.fetch);
      const unset = deps({ env: {} });
      expect(await runCli(['check', '--cert', nodeA], unset.cliDeps)).toBe(3);
      expect(unset.out).toEqual([]);
      expect(unset.err).toHaveLength(1);
      expect(unset.err[0]).toContain('SYMBOL_NODE_URL is required');
      const badZone = deps({
        env: { SYMBOL_NODE_URL: 'https://node.test:3001', SYMBOL_TIMEZONE: 'Not/AZone' },
      });
      expect(await runCli(['check', '--cert', nodeA], badZone.cliDeps)).toBe(3);
      expect(badZone.out).toEqual([]);
      expect(badZone.err).toHaveLength(1);
      expect(badZone.err[0]).toContain('SYMBOL_TIMEZONE');
      expect(fake.requests).toEqual([]);
    });

    it('prints nothing on stdout for a node on another network, with --cert too', async () => {
      // The node answers /node/info, as mainnet: the configuration names another network.
      const fake = createFakeFetch(mainnetRoutes());
      vi.stubGlobal('fetch', fake.fetch);
      const { cliDeps, out, err } = deps({
        env: { SYMBOL_NODE_URL: 'https://node.test:3001', SYMBOL_NETWORK: 'testnet' },
      });
      expect(await runCli(['check', '--cert', nodeA], cliDeps)).toBe(3);
      expect(out).toEqual([]);
      expect(err).toEqual([
        'symbol-mcp-server check: SYMBOL_NETWORK=testnet but node node.test:3001 is on mainnet. Fix SYMBOL_NODE_URL or SYMBOL_NETWORK; a node on another network than SYMBOL_NETWORK is never used.',
      ]);
      expect(fake.requests.map((u) => u.pathname)).toEqual(['/node/info']);
    });

    it.each([
      ['with --cert', ['check', '--cert', nodeA]],
      ['without --cert', ['check']],
    ])(
      'reports an exception that escapes the run as an unexpected error, not as a failed start (%s)',
      async (_case, argv) => {
        // Start-up does not read the clock, so it succeeds. The run then fails where it stamps the
        // report, outside every item. A RestError is the case to tell apart: taken for a failed
        // start, it would be worded as one.
        vi.stubGlobal('fetch', createFakeFetch(mainnetRoutes()).fetch);
        const { cliDeps, out, err } = deps({
          now: () => {
            throw new RestError('unreachable', 'the clock failed', '/node/info');
          },
        });
        expect(await runCli(argv, cliDeps)).toBe(3);
        expect(out).toEqual([]);
        expect(err.at(-1)).toBe('symbol-mcp-server check: unexpected error: the clock failed');
        expect(err.join('\n')).not.toContain('could not read');
      },
    );

    it('runCheckWithoutNode skips all six items when no file is named', async () => {
      const report = await runCheckWithoutNode(
        { host: 'node.test:3001', timeZone: undefined },
        TEST_NOW,
        { account: null, warnDays: 14 },
      );
      expect(CheckReportSchema.parse(report)).toEqual(report);
      expect(report).toEqual({
        verdict: 'error',
        exitCode: 3,
        node: { host: 'node.test:3001', network: 'unknown' },
        checkedAt: { utc: '2026-09-10T03:05:00.000Z' },
        checks: [
          ...skippedItems,
          { id: 'certificate', status: 'skip', detail: NO_CERT, hint: null },
        ],
        warnDays: 14,
        account: null,
      });
    });
  });
});

describe('formatCheckText and formatCheckJson', () => {
  const report: CheckReport = {
    verdict: 'fail',
    exitCode: 2,
    node: { host: 'node.test:3001', network: 'mainnet' },
    checkedAt: { utc: '2026-09-10T03:05:00.000Z', local: '2026-09-10T12:05:00+09:00' },
    checks: [
      { id: 'node_health', status: 'ok', detail: 'healthy', hint: 'never shown for ok' },
      { id: 'version_drift', status: 'warn', detail: 'BEHIND the majority.', hint: 'Plan it.' },
      { id: 'harvester_watch', status: 'skip', detail: 'not set', hint: null },
      { id: 'voting_key_status', status: 'fail', detail: 'no active\nvoting key', hint: null },
      { id: 'finality_participation', status: 'fail', detail: 'no key', hint: 'two\n lines' },
    ],
    warnDays: 14,
    account: ADDRESS,
  };

  it('prints the verdict line, one line per item, and a hint line under warn and fail', () => {
    expect(formatCheckText(report)).toBe(
      [
        'symbol check: FAIL (node.test:3001, mainnet, 2026-09-10T12:05:00+09:00)',
        '[ok] node_health: healthy',
        '[warn] version_drift: BEHIND the majority.',
        '  hint: Plan it.',
        '[skip] harvester_watch: not set',
        '[fail] voting_key_status: no active voting key',
        '[fail] finality_participation: no key',
        '  hint: two lines',
        '',
      ].join('\n'),
    );
  });

  it('prints one line per file under the certificate item, after its hint line', () => {
    const fingerprint = Array.from({ length: 32 }, () => 'AB').join(':');
    const files = [
      {
        path: 'node/cert/node.crt.pem',
        status: 'ok',
        notAfter: '2027-10-05T02:11:09.000Z',
        daysLeft: 366,
        fingerprint256: fingerprint,
        commonName: 'test-node-a',
        reason: null,
      },
      {
        path: 'rest/cert/node.key.pem',
        status: 'fail',
        notAfter: null,
        daysLeft: null,
        fingerprint256: null,
        commonName: null,
        reason: 'a private key was passed; pass the certificate (.crt.pem)',
      },
    ] as const;
    const withFiles: CheckReport = {
      ...report,
      checks: [
        { id: 'node_health', status: 'ok', detail: 'healthy', hint: null },
        { id: 'certificate', status: 'fail', detail: 'fail (two files)', hint: 'a hint', files },
      ],
    };
    expect(formatCheckText(withFiles).split('\n').slice(1)).toEqual([
      '[ok] node_health: healthy',
      '[fail] certificate: fail (two files)',
      '  hint: a hint',
      `  node/cert/node.crt.pem: ok, expires 2027-10-05T02:11:09.000Z, 366 days left, sha256 ${fingerprint}`,
      '  rest/cert/node.key.pem: fail, a private key was passed; pass the certificate (.crt.pem)',
      '',
    ]);
    expect(JSON.parse(formatCheckJson(withFiles))).toEqual(withFiles);
    // A skipped certificate item has no file lines.
    const skipped = formatCheckText({
      ...report,
      checks: [{ id: 'certificate', status: 'skip', detail: 'no --cert given', hint: null }],
    });
    expect(skipped.split('\n').slice(1)).toEqual(['[skip] certificate: no --cert given', '']);
  });

  it('falls back to UTC without a time zone and uses no escape sequences', () => {
    const utc = formatCheckText({ ...report, checkedAt: { utc: '2026-09-10T03:05:00.000Z' } });
    expect(utc.split('\n')[0]).toBe(
      'symbol check: FAIL (node.test:3001, mainnet, 2026-09-10T03:05:00.000Z)',
    );
    // biome-ignore lint/suspicious/noControlCharactersInRegex: this is exactly what we check for
    expect(utc).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  });

  it('prints the report itself as one JSON document', () => {
    expect(JSON.parse(formatCheckJson(report))).toEqual(report);
    expect(formatCheckJson(report).endsWith('}\n')).toBe(true);
  });

  it('keeps words apart and drops control and format characters in the text lines', () => {
    const at = (codePoint: number) => String.fromCodePoint(codePoint);
    const text = formatCheckText({
      ...report,
      checks: [
        {
          id: 'node_health',
          status: 'fail',
          detail: `lag\t19 blocks${at(0x2028)}then${at(0x0d)}more${at(0x1b)}[2J${at(0xe0041)}`,
          hint: `check${at(0x85)}the node${at(0x202e)}`,
        },
      ],
    });
    expect(text.split('\n').slice(1, 3)).toEqual([
      '[fail] node_health: lag 19 blocks then more[2J',
      '  hint: check the node',
    ]);
  });
});

describe('printableItem', () => {
  const at = (codePoint: number) => String.fromCodePoint(codePoint);

  it('turns details and hints into one clean line for both output formats', () => {
    expect(
      printableItem({
        status: 'warn',
        detail: `two${at(0x0a)} lines${at(0x09)}and${at(0x9b)}31m${at(0x200b)}`,
        hint: `a${at(0x2029)}b${at(0xe0001)}${at(0xe0061)}`,
      }),
    ).toEqual({ status: 'warn', detail: 'two lines and31m', hint: 'a b' });
    expect(printableItem({ status: 'ok', detail: 'healthy', hint: null })).toEqual({
      status: 'ok',
      detail: 'healthy',
      hint: null,
    });
  });
});

describe('src/cli/', () => {
  it('imports nothing from the MCP SDK, so it can move to its own package', () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'cli');
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    expect(files.sort()).toEqual(['certificate.ts', 'check.ts', 'format.ts']);
    for (const file of files) {
      expect(readFileSync(join(dir, file), 'utf8')).not.toMatch(/from\s+'@modelcontextprotocol/);
    }
  });
});
