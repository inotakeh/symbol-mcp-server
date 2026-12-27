/**
 * Every failed request to the node tells the reader what to do next, not only what went wrong
 * (describeError in src/tools/_shared.ts). The table has one entry per RestErrorKind, so a new
 * kind does not compile here until it has a next step too.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MAX_BODY_BYTES, RestError, type RestErrorKind } from '../../src/client/rest.js';
import { describeError } from '../../src/tools/_shared.js';
import {
  ALIAS_NAMESPACE_NAME,
  createTestContext,
  jsonResponse,
  mainnetRoutes,
  resourceNotFound,
  startTestServer,
  TEST_NODE_HOST,
  type TestServer,
} from './harness.js';

const ADDRESS = 'NCV5HRBSFEGTPNBIUPBVAGWXWXZ43C4TNOQUYUY';

const NEXT_STEP: Record<RestErrorKind, RegExp> = {
  timeout:
    /Retry once; if it still does not answer, check that the node is up, or raise SYMBOL_REQUEST_TIMEOUT_MS\.$/,
  unreachable: /Verify SYMBOL_NODE_URL /,
  not_found: /check the identifier and whether you meant mainnet or testnet\.$/,
  route_not_found: /Set SYMBOL_NODE_URL to the REST URL of an up-to-date API node /,
  http: /retry later or point SYMBOL_NODE_URL at another node /,
  redirect: /Set SYMBOL_NODE_URL to the node's REST API URL itself /,
  invalid_response: /try another node\.$/,
  too_large: /Ask for less in one call \(a smaller pageSize or a shorter period\)\. /,
};

let server: TestServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.unstubAllGlobals();
});

describe('error texts', () => {
  it.each(Object.entries(NEXT_STEP))('a %s error has a next step', async (kind, nextStep) => {
    const { ctx } = await createTestContext();
    const err = new RestError(kind as RestErrorKind, 'internal message', '/chain/info', 500);
    const text = describeError(err, ctx);
    expect(text).toContain(TEST_NODE_HOST);
    expect(text).toMatch(nextStep);
    expect(text).not.toContain('internal message');
  });

  it('says so when a response is over the size limit, and what to ask for instead', async () => {
    server = await startTestServer({
      routes: {
        ...mainnetRoutes(),
        // Declared over the limit: refused unread.
        'GET /transactions/confirmed': () =>
          jsonResponse({}, 200, { 'content-length': String(DEFAULT_MAX_BODY_BYTES + 1) }),
      },
    });
    const result = await server.callTool('symbol_transaction_search', { address: ADDRESS });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(
      /^The response from node\.test:3001 for \/transactions\/confirmed\?\S+ exceeded the size limit and was discarded\. Ask for less in one call /,
    );
  });

  it('says what to check when a namespace points at an address without an account', async () => {
    server = await startTestServer({
      routes: { ...mainnetRoutes(), [`GET /accounts/${ADDRESS}`]: resourceNotFound(ADDRESS) },
    });
    const result = await server.callTool('symbol_account_get', { account: ALIAS_NAMESPACE_NAME });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(
      /so the alias may point at an unused address: check the name, or pass the address or public key of the account you mean\.$/,
    );
  });
});
