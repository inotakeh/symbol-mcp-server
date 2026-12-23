/**
 * Command-line handling for the `symbol-mcp-server` binary.
 *
 * MCP hosts start the server with no arguments, so any argument comes from a human at a
 * terminal or from cron. In server mode stdout is reserved for JSON-RPC and must stay silent even
 * when the process exits immediately, so help, version and every error go to stderr. The only
 * thing ever written to stdout is the report of the `check` subcommand, which never serves MCP.
 */
import { resolve } from 'node:path';
import { CERT_FAIL_DAYS, DEFAULT_CERT_WARN_DAYS, MIN_CERT_WARN_DAYS } from './cli/certificate.js';
import {
  type CheckReport,
  type ConfiguredNode,
  DEFAULT_WARN_DAYS,
  MAX_WARN_DAYS,
  MIN_WARN_DAYS,
  runCheck,
  runCheckWithoutNode,
} from './cli/check.js';
import { formatCheckJson, formatCheckText } from './cli/format.js';
import { RestError } from './client/rest.js';
import {
  ConfigError,
  DEFAULT_REQUEST_TIMEOUT_MS,
  loadConfig,
  NetworkVerificationError,
  REDIRECT_ADVICE,
} from './config.js';
import { type AppContext, createAppContext } from './context.js';
import { classifyAccountId } from './domain/address.js';
import { toSingleLine } from './domain/sanitize.js';
import { SERVER_NAME } from './server.js';
import { ACCOUNT_INPUT_HINT } from './tools/_accounts.js';
import { maskIdentifier } from './tools/_shared.js';

export interface CheckCliOptions {
  readonly account: string | null;
  readonly warnDays: number;
  /** The --cert paths as given, in the order given; empty without --cert. */
  readonly certPaths: readonly string[];
  readonly certWarnDays: number;
  readonly format: 'text' | 'json';
  readonly quiet: boolean;
}

export type CliCommand =
  | { readonly mode: 'serve' }
  | { readonly mode: 'help' }
  | { readonly mode: 'version' }
  | { readonly mode: 'check'; readonly options: CheckCliOptions }
  | { readonly mode: 'check_usage'; readonly message: string }
  | { readonly mode: 'unknown'; readonly arg: string };

const HELP_FLAGS = new Set(['--help', '-h', 'help']);
const VERSION_FLAGS = new Set(['--version', '-v', '-V', 'version']);
/** Flags of `check` that take a value, with the example shown when the value is missing. */
const CHECK_VALUE_FLAGS: ReadonlyMap<string, string> = new Map([
  ['--account', '<address|publicKey|namespace>'],
  ['--warn-days', String(DEFAULT_WARN_DAYS)],
  ['--cert', '<path>'],
  ['--cert-warn-days', String(DEFAULT_CERT_WARN_DAYS)],
  ['--format', 'json'],
]);
/** The one flag of `check` that may be repeated: one certificate file each time. */
const CERT_FLAG = '--cert';

/** Interprets `process.argv.slice(2)`. The first recognised word wins; anything else is unknown. */
export function parseCliArgs(argv: readonly string[]): CliCommand {
  const first = argv[0];
  if (first === undefined) return { mode: 'serve' };
  if (HELP_FLAGS.has(first)) return { mode: 'help' };
  if (VERSION_FLAGS.has(first)) return { mode: 'version' };
  if (first === 'check') return parseCheckArgs(argv.slice(1));
  return { mode: 'unknown', arg: first };
}

/** Flags of `check`, as `--flag value` or `--flag=value`. Anything unexpected is a usage error. */
function parseCheckArgs(args: readonly string[]): CliCommand {
  const usage = (message: string): CliCommand => ({ mode: 'check_usage', message });
  const values = new Map<string, string>();
  const certPaths: string[] = [];
  let quiet = false;
  for (let i = 0; i < args.length; i++) {
    const token = args[i] ?? '';
    if (HELP_FLAGS.has(token)) return { mode: 'help' };
    const eq = token.indexOf('=');
    const flag = eq < 0 ? token : token.slice(0, eq);
    if (flag === '--quiet') {
      if (eq >= 0) return usage('--quiet takes no value.');
      quiet = true;
      continue;
    }
    if (!CHECK_VALUE_FLAGS.has(flag)) {
      return usage(
        `unknown argument ${JSON.stringify(maskIdentifier(token))}. Options are --account, --warn-days, --cert, --cert-warn-days, --format and --quiet.`,
      );
    }
    if (flag !== CERT_FLAG && values.has(flag)) return usage(`${flag} was given more than once.`);
    let value: string | undefined;
    if (eq >= 0) {
      value = token.slice(eq + 1);
    } else {
      value = args[i + 1];
      i++;
    }
    if (value === undefined || value === '' || value.startsWith('--')) {
      return usage(`${flag} needs a value, e.g. ${flag} ${CHECK_VALUE_FLAGS.get(flag)}.`);
    }
    if (flag === CERT_FLAG) certPaths.push(value);
    else values.set(flag, value);
  }

  // The same path twice would make the comparison of the copies pass without comparing anything.
  // Paths are compared as written (after resolving "." and ".."); the file system is not asked,
  // so a link to the same file, or another spelling of it, is not noticed.
  const seenCerts = new Set<string>();
  for (const path of certPaths) {
    const file = resolve(path);
    if (seenCerts.has(file)) {
      return usage(
        `${CERT_FLAG} ${JSON.stringify(toSingleLine(path))} was given more than once. Pass each copy of the certificate once.`,
      );
    }
    seenCerts.add(file);
  }

  let certWarnDays = DEFAULT_CERT_WARN_DAYS;
  const rawCertDays = values.get('--cert-warn-days');
  if (rawCertDays !== undefined) {
    const n = /^\d+$/.test(rawCertDays) ? Number(rawCertDays) : Number.NaN;
    if (!(Number.isSafeInteger(n) && n >= MIN_CERT_WARN_DAYS)) {
      return usage(
        `--cert-warn-days must be a whole number, ${MIN_CERT_WARN_DAYS} or more (default ${DEFAULT_CERT_WARN_DAYS}), got ${JSON.stringify(maskIdentifier(rawCertDays))}.`,
      );
    }
    certWarnDays = n;
  }

  let warnDays = DEFAULT_WARN_DAYS;
  const rawDays = values.get('--warn-days');
  if (rawDays !== undefined) {
    const n = /^\d{1,3}$/.test(rawDays) ? Number(rawDays) : Number.NaN;
    if (!(n >= MIN_WARN_DAYS && n <= MAX_WARN_DAYS)) {
      return usage(
        `--warn-days must be a whole number from ${MIN_WARN_DAYS} to ${MAX_WARN_DAYS} (default ${DEFAULT_WARN_DAYS}), got ${JSON.stringify(maskIdentifier(rawDays))}.`,
      );
    }
    warnDays = n;
  }

  const format = values.get('--format') ?? 'text';
  if (format !== 'text' && format !== 'json') {
    return usage(`--format must be text or json, got ${JSON.stringify(maskIdentifier(format))}.`);
  }

  const account = values.get('--account') ?? null;
  if (account !== null && classifyAccountId(account).kind === 'invalid') {
    return usage(
      `--account ${JSON.stringify(maskIdentifier(account.trim()))} is not a valid Symbol account identifier. ${ACCOUNT_INPUT_HINT}`,
    );
  }
  return {
    mode: 'check',
    options: { account, warnDays, certPaths, certWarnDays, format, quiet },
  };
}

export interface CliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Receives the check report, newline included. Never called in server mode. */
  readonly stdout: (text: string) => void;
  /** Receives one message per call, without the trailing newline. */
  readonly stderr: (text: string) => void;
  /** Starts the MCP server over stdio: the no-argument mode. */
  readonly serve: () => Promise<void>;
  readonly version: string;
  readonly now: () => Date;
}

function unexpectedErrorText(err: unknown): string {
  return `unexpected error: ${err instanceof Error ? err.message : String(err)}`;
}

/**
 * Why the check could not even start, as the one or two stderr lines of exit code 3.
 * `certificatesJudged`: the --cert files are reported all the same, so "nothing was checked"
 * would not be true.
 */
function startupFailureText(err: unknown, env: CliDeps['env'], certificatesJudged = false): string {
  if (err instanceof ConfigError) {
    return `${err.message}\nThe check reads the same environment variables as the server; run "${SERVER_NAME} --help" for the list.`;
  }
  if (err instanceof NetworkVerificationError) return err.message;
  if (err instanceof RestError) {
    let host = 'the node';
    try {
      // Before a report, the host as the report names it; without one, the line is as it was.
      host = certificatesJudged
        ? configuredNode(env).host
        : new URL(env.SYMBOL_NODE_URL ?? '').host;
    } catch {
      // loadConfig has already accepted the URL; keep the generic wording if it somehow fails.
    }
    const status = err.status ? ` ${err.status}` : '';
    const advice =
      err.kind === 'redirect'
        ? `Redirects are never followed. ${REDIRECT_ADVICE}`
        : 'Verify SYMBOL_NODE_URL (scheme, host, and port: 3000 for http, 3001 for https) and that the node is up and reachable from this machine.';
    const consequence = certificatesJudged
      ? 'so no check of the node could be made'
      : 'so nothing was checked';
    return `could not read ${err.path} from ${host} (${err.kind}${status}), ${consequence}.\n${advice}`;
  }
  return unexpectedErrorText(err);
}

/** The configured node as a report names it when no AppContext could be built. */
function configuredNode(env: CliDeps['env']): ConfiguredNode {
  // createAppContext threw a RestError, so loadConfig has already accepted this environment.
  const config = loadConfig(env);
  return { host: new URL(config.nodeUrl).host, timeZone: config.timeZone };
}

/**
 * Why the MCP server could not start, or started without the node: for the one stderr line that
 * index.ts prints after "failed to start:", or startup.ts after "Cause:". Configuration errors
 * carry their own advice; a redirect gets REDIRECT_ADVICE, which its bare message does not include.
 */
export function serverStartupFailureText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return err instanceof RestError && err.kind === 'redirect'
    ? `${message}. ${REDIRECT_ADVICE}`
    : message;
}

async function runCheckCommand(options: CheckCliOptions, deps: CliDeps): Promise<number> {
  const say = (text: string) => deps.stderr(`${SERVER_NAME} check: ${text}`);
  const checkOptions = {
    account: options.account,
    warnDays: options.warnDays,
    certPaths: options.certPaths,
    certWarnDays: options.certWarnDays,
  };
  let ctx: AppContext | null = null;
  try {
    ctx = await createAppContext(deps.env, SERVER_NAME, deps.version, deps.now);
  } catch (err) {
    // The configuration was read and only /node/info was not: the --cert files are on this
    // machine and are judged all the same. Without --cert there is nothing to report.
    const judgeFiles = err instanceof RestError && options.certPaths.length > 0;
    say(startupFailureText(err, deps.env, judgeFiles));
    if (!judgeFiles) return 3;
  }
  // Apart from the failed start above: an exception that escapes the run is not a failed start,
  // and must not be reported as one.
  let report: CheckReport;
  try {
    report =
      ctx === null
        ? await runCheckWithoutNode(configuredNode(deps.env), deps.now(), checkOptions)
        : await runCheck(ctx, { ...checkOptions, onDiagnostic: say });
  } catch (err) {
    say(unexpectedErrorText(err));
    return 3;
  }
  // --quiet keeps cron silent on success; anything else must reach the mail.
  if (!(options.quiet && report.exitCode === 0)) {
    deps.stdout(options.format === 'json' ? formatCheckJson(report) : formatCheckText(report));
  }
  return report.exitCode;
}

/**
 * Runs the binary for `argv` and returns the exit code; index.ts only wires the real process in.
 * Server mode returns once the stdio transport is listening (a start-up failure is thrown to the
 * caller, as before); every other mode returns when it is done.
 */
export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const cli = parseCliArgs(argv);
  switch (cli.mode) {
    case 'serve':
      await deps.serve();
      return 0;
    case 'help':
      deps.stderr(helpText(SERVER_NAME, deps.version));
      return 0;
    case 'version':
      deps.stderr(`${SERVER_NAME} ${deps.version}`);
      return 0;
    case 'check':
      return runCheckCommand(cli.options, deps);
    case 'check_usage':
      deps.stderr(
        `${SERVER_NAME} check: ${cli.message}\nRun "${SERVER_NAME} --help" for the options and exit codes.`,
      );
      return 3;
    default:
      deps.stderr(
        `${SERVER_NAME}: unknown argument ${JSON.stringify(cli.arg)}. The server is configured through environment variables, not flags; run "${SERVER_NAME} --help" for the list.`,
      );
      return 2;
  }
}

export interface EnvVarDoc {
  readonly name: string;
  readonly required: boolean;
  readonly description: string;
}

/** Mirrors `loadConfig` in config.ts. Keep the two in sync when adding a variable. */
export const ENV_VARS: readonly EnvVarDoc[] = [
  {
    name: 'SYMBOL_NODE_URL',
    required: true,
    description:
      'REST URL of the Symbol node to query, e.g. https://<node-host>:3001. https:// is required (http:// only for localhost / 127.0.0.1 / [::1]). The port is used exactly as given.',
  },
  {
    name: 'SYMBOL_NETWORK',
    required: false,
    description:
      '"mainnet" or "testnet". When set, start-up fails if the node reports a different network.',
  },
  {
    name: 'SYMBOL_TIMEZONE',
    required: false,
    description:
      'IANA time zone such as Asia/Tokyo. Adds a local time next to every UTC timestamp in tool output.',
  },
  {
    name: 'SYMBOL_REFERENCE_NODES',
    required: false,
    description:
      'Comma-separated https:// node URLs that symbol_network_compare and symbol_version_drift check against. No other host is ever contacted.',
  },
  {
    name: 'SYMBOL_REQUEST_TIMEOUT_MS',
    required: false,
    description: `Per-request timeout in milliseconds, 100 to 600000. Default ${DEFAULT_REQUEST_TIMEOUT_MS}.`,
  },
  {
    name: 'SYMBOL_STATE_DIR',
    required: false,
    description:
      'Absolute directory where symbol_harvesting_status keeps one snapshot file per node (unlocked harvester public keys, heights and times; no secrets) when it is asked to compare or save. Created on first save. Unset: the tool reports the current list without a comparison.',
  },
];

function wrap(text: string, width: number, indent: string): string {
  const words = text.split(' ');
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line.length > 0 && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line.length === 0 ? word : `${line} ${word}`;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines.map((l) => `${indent}${l}`).join('\n');
}

export function helpText(serverName: string, version: string): string {
  const out: string[] = [];
  out.push(`${serverName} ${version}`);
  out.push('Read-only MCP server for the Symbol blockchain (stdio transport).');
  out.push('');
  out.push('Usage:');
  out.push(`  SYMBOL_NODE_URL=https://<node-host>:3001 ${serverName}`);
  out.push(`  ${serverName} check        One-shot node health check for cron (see below)`);
  out.push(`  ${serverName} --help       Show this message and exit`);
  out.push(`  ${serverName} --version    Print the version and exit`);
  out.push('');
  out.push('The server is normally started by an MCP host (Claude Desktop, Claude Code, ...),');
  out.push('which passes the environment variables below. stdout carries JSON-RPC; all logs and');
  out.push('this help text go to stderr.');
  out.push('');
  out.push('Environment variables:');
  for (const v of ENV_VARS) {
    out.push(`  ${v.name}${v.required ? '  (required)' : ''}`);
    out.push(wrap(v.description, 72, '      '));
  }
  out.push('');
  out.push('Check mode (no MCP client; same environment variables, SYMBOL_NODE_URL required):');
  out.push(`  ${serverName} check [--account <address|publicKey|namespace>]`);
  out.push('      [--warn-days <n>] [--cert <path>]... [--cert-warn-days <n>]');
  out.push('      [--format text|json] [--quiet]');
  out.push('  Runs node_health, version_drift, harvester_watch (needs SYMBOL_STATE_DIR) and, with');
  out.push('  --account, voting_key_status and finality_participation: the judgments of the MCP');
  out.push('  tools, read as ok / warn / fail / skip. With --cert it also reads the given node');
  out.push('  certificate files on this machine (certificate): their expiry, and whether they are');
  out.push('  copies of one certificate. The report goes to stdout. Nothing is sent anywhere: let');
  out.push("  cron's MAILTO mail the output.");
  out.push('    --account <id>    Voting account: address, public key or namespace name');
  out.push(
    `    --warn-days <n>   Warn when the active voting key expires within n days (${MIN_WARN_DAYS}-${MAX_WARN_DAYS}, default ${DEFAULT_WARN_DAYS})`,
  );
  out.push('    --cert <path>     Certificate file to check (node.crt.pem); repeat for each copy.');
  out.push('                      Run on the machine that holds the files. A PEM private key');
  out.push('                      is refused; of a certificate only the expiry date, the');
  out.push('                      fingerprint and the common name are reported');
  out.push('    --cert-warn-days <n>');
  out.push(
    `                      Warn when a certificate has fewer than n days left (${MIN_CERT_WARN_DAYS} or more,`,
  );
  out.push(
    `                      default ${DEFAULT_CERT_WARN_DAYS}); fewer than ${CERT_FAIL_DAYS} days left, or expired, always fails`,
  );
  out.push('    --format <f>      text (default) or json');
  out.push('    --quiet           Print nothing when the exit code is 0');
  out.push('  Exit codes: 0 all ok or skipped, 1 warnings, 2 failures,');
  out.push('              3 could not run (configuration, node unreachable, bad arguments)');
  out.push('');
  out.push('Choosing a node: your own node is best. Public mainnet and testnet nodes are listed');
  out.push('at https://nodewatch.symbol.tools/; use the REST URL of an API node there, usually');
  out.push('https://<node-host>:3001.');
  out.push('');
  out.push('On start-up the server fetches /node/info, detects mainnet or testnet from the');
  out.push(`generation hash seed and logs "${serverName} <version>: <network> via <host>".`);
  out.push('When the node cannot be read, the server starts without it: every tool call asks the');
  out.push('node again and answers with the reason until it replies.');
  return out.join('\n');
}
