/**
 * The server starts although the node cannot be read (startServerContext in src/startup.ts): it
 * lists its tools, answers every call with the reason, and works once the node answers. Claude Code
 * and Claude Desktop do not start a stdio server again by themselves after it has exited, so
 * without this the tools were missing exactly when someone asked whether the node was all right.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REDIRECT_ADVICE } from '../../src/config.js';
import { PROMPTS, TOOLS } from '../../src/server.js';
import { STARTED_WITHOUT_NODE_NOTE } from '../../src/tools/_shared.js';
import {
  fixture,
  jsonResponse,
  mainnetRoutes,
  type RouteHandler,
  SMOKE_CALLS,
  startTestServer,
  TEST_NODE_HOST,
  type TestServer,
} from './harness.js';

let server: TestServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

const NODE_INFO = fixture<Record<string, unknown>>('mainnet/node-info.json');
const TESTNET_INFO = {
  ...NODE_INFO,
  networkGenerationHashSeed: '49D6E1CE276A85B70EAFE52349AACCA389302E7A9754BCF1221E79494FC665A4',
  networkIdentifier: 152,
};

const down: RouteHandler = () => {
  throw new TypeError('fetch failed');
};
const up: RouteHandler = () => jsonResponse(NODE_INFO);
const UNREACHABLE = `Could not connect to node ${TEST_NODE_HOST}. Verify SYMBOL_NODE_URL (scheme, host, and port: 3000 for http, 3001 for https) and that the node is reachable from this machine.`;
const STARTED =
  'symbol-mcp-server 0.0.0-test: started without the node; every tool call asks it again.';
const SERVING = `symbol-mcp-server 0.0.0-test: mainnet via ${TEST_NODE_HOST}`;

/** Starts the server on a node whose /node/info answer can be changed while the server runs. */
async function start(
  info: RouteHandler,
  options: { env?: Record<string, string>; era?: 'legacy' | 'modern' } = {},
) {
  const node = { info };
  server = await startTestServer({
    ...options,
    routes: {
      ...mainnetRoutes(),
      'GET /node/info': (request: Request, url: URL) => node.info(request, url),
    },
  });
  return { server, node };
}

const paths = (s: TestServer) => s.requests.map((u) => u.pathname);

describe('a server that starts while the node is down', () => {
  it.each(['legacy', 'modern'] as const)(
    'lists its tools and prompts, and every tool answers with the reason (%s era)',
    async (era) => {
      const { server } = await start(down, { era });
      expect(server.log).toEqual([
        `${STARTED} Cause: could not reach ${TEST_NODE_HOST} for /node/info`,
      ]);
      const { tools } = await server.client.listTools();
      expect(tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
      const { prompts } = await server.client.listPrompts();
      expect(prompts.map((p) => p.name)).toEqual(PROMPTS.map((p) => p.name));

      const answer = `${UNREACHABLE} ${STARTED_WITHOUT_NODE_NOTE}`;
      for (const [name, args] of SMOKE_CALLS) {
        const result = await server.callTool(name, args);
        expect(result, name).toEqual({
          isError: true,
          text: answer,
          textBlocks: [answer],
          structuredContent: undefined,
        });
      }
      // One question at start-up and one per call, always to the configured node, nothing else.
      expect(paths(server)).toEqual(Array(1 + SMOKE_CALLS.length).fill('/node/info'));
      expect(new Set(server.requests.map((u) => u.host))).toEqual(new Set([TEST_NODE_HOST]));
      expect(server.log).toHaveLength(1);
    },
  );

  const FAILURES: Array<[string, RouteHandler, string, string]> = [
    [
      'a timeout',
      () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
      `${TEST_NODE_HOST} did not answer /node/info within 10000 ms`,
      `Node ${TEST_NODE_HOST} did not answer /node/info within 10000 ms. Retry once; if it still does not answer, check that the node is up, or raise SYMBOL_REQUEST_TIMEOUT_MS.`,
    ],
    [
      'HTTP 503',
      () => jsonResponse({ code: 'ServiceUnavailable', message: 'down' }, 503),
      `${TEST_NODE_HOST} answered HTTP 503 for /node/info`,
      `Node ${TEST_NODE_HOST} answered HTTP 503 for /node/info. The node may be overloaded or misconfigured; retry later or point SYMBOL_NODE_URL at another node (see https://nodewatch.symbol.tools/).`,
    ],
    [
      'a redirect',
      () =>
        new Response(null, { status: 301, headers: { location: 'https://elsewhere.example/' } }),
      `${TEST_NODE_HOST} answered /node/info with a redirect (HTTP 301), which is not followed. ${REDIRECT_ADVICE}`,
      `Node ${TEST_NODE_HOST} answered /node/info with a redirect (HTTP 301), which this server never follows. ${REDIRECT_ADVICE}`,
    ],
    [
      'an unexpected body',
      () => jsonResponse({ unexpected: true }),
      `${TEST_NODE_HOST} returned an unexpected shape for /node/info`,
      `Node ${TEST_NODE_HOST} returned an unexpected response shape for /node/info. It may run an incompatible catapult-rest version; try another node.`,
    ],
    [
      // No network is known yet, so the answer must not name one ("not found on … (mainnet)").
      'HTTP 404',
      () => new Response('not here', { status: 404 }),
      `/node/info was not found on ${TEST_NODE_HOST}`,
      `${TEST_NODE_HOST} has no /node/info, so it does not look like the REST API of a Symbol node. Set SYMBOL_NODE_URL to the node's REST API URL, usually https://<node-host>:3001.`,
    ],
  ];
  it.each(FAILURES)('starts and gives the reason when /node/info gets %s', async (...row) => {
    const [, route, cause, reason] = row;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { server } = await start(route);
    expect(server.log).toEqual([`${STARTED} Cause: ${cause}`]);
    const result = await server.callTool('symbol_node_status');
    expect(result.isError).toBe(true);
    expect(result.text).toBe(`${reason} ${STARTED_WITHOUT_NODE_NOTE}`);
    // Known failures: nothing is reported as an unexpected internal error, here or on stderr.
    expect(errors).not.toHaveBeenCalled();
    expect(new Set(server.requests.map((u) => u.host))).toEqual(new Set([TEST_NODE_HOST]));
  });

  it('works without a restart once the node answers, and verifies the network only once', async () => {
    const { server, node } = await start(down);
    expect((await server.callTool('symbol_fee_estimate')).isError).toBe(true);
    node.info = up;
    const fee = await server.callTool('symbol_fee_estimate');
    expect(fee.isError).toBe(false);
    expect(fee.text).not.toContain(STARTED_WITHOUT_NODE_NOTE);
    // The line of a normal start, when the network is known.
    expect(server.log.slice(1)).toEqual([SERVING]);
    const asked = paths(server).filter((p) => p === '/node/info').length;
    expect(asked).toBe(3);

    for (const [name, args] of SMOKE_CALLS) {
      const result = await server.callTool(name, args);
      expect(result.isError, `${name}: ${result.text}`).toBe(false);
    }
    expect(server.log).toHaveLength(2);
    // Verified for good: a node that goes down again gets the answers of any later failure.
    node.info = down;
    const later = await server.callTool('symbol_harvesting_status');
    expect(later).toMatchObject({ isError: true, text: UNREACHABLE });
  });

  it('asks the node once for calls that arrive together', async () => {
    const { server, node } = await start(down);
    node.info = up;
    const before = server.requests.length;
    const results = await Promise.all([
      server.callTool('symbol_fee_estimate'),
      server.callTool('symbol_mosaic_get', { mosaic: 'symbol.xym' }),
      server.callTool('symbol_fee_estimate', { transactionSizeBytes: 200 }),
    ]);
    expect(results.map((r) => r.isError)).toEqual([false, false, false]);
    expect(
      paths(server)
        .slice(before)
        .filter((p) => p === '/node/info'),
    ).toHaveLength(1);
    expect(server.log.slice(1)).toEqual([SERVING]);
  });

  it('never reads a node that turns out to be on another network', async () => {
    const { server, node } = await start(down, { env: { SYMBOL_NETWORK: 'mainnet' } });
    node.info = () => jsonResponse(TESTNET_INFO);
    for (const [name, args] of SMOKE_CALLS) {
      const result = await server.callTool(name, args);
      expect(result.isError, name).toBe(true);
      expect(result.text).toBe(
        `SYMBOL_NETWORK=mainnet but node ${TEST_NODE_HOST} is on testnet. Fix SYMBOL_NODE_URL or SYMBOL_NETWORK; a node on another network than SYMBOL_NETWORK is never used.`,
      );
    }
    node.info = () => jsonResponse({ ...NODE_INFO, networkGenerationHashSeed: 'F'.repeat(64) });
    expect((await server.callTool('symbol_network_info')).text).toMatch(
      /^Node node\.test:3001 reports an unknown network .* Only Symbol mainnet and testnet are supported: set SYMBOL_NODE_URL to a node of one of them \(see https:\/\/nodewatch\.symbol\.tools\/\)\.$/,
    );
    expect(new Set(paths(server))).toEqual(new Set(['/node/info']));
    expect(server.log).toHaveLength(1);
  });
});
