import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, NetworkVerificationError } from '../../src/config.js';
import { startServerContext } from '../../src/startup.js';
import { createFakeFetch, fixture, jsonResponse, type RouteHandler } from '../tools/harness.js';

const NODE_INFO = fixture<Record<string, unknown>>('mainnet/node-info.json');
const NODE = { SYMBOL_NODE_URL: 'https://node.test:3001' };

describe('startServerContext', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubNode(info: unknown) {
    const fake = createFakeFetch({ 'GET /node/info': info });
    vi.stubGlobal('fetch', fake.fetch);
    return fake;
  }
  async function start(env: Record<string, string>) {
    const log: string[] = [];
    const ctx = await startServerContext(env, '1.2.3', (line) => log.push(line));
    return { ctx, log };
  }

  it('verifies the network and logs one line with the node and the optional settings', async () => {
    const fake = stubNode(NODE_INFO);
    const { ctx, log } = await start(NODE);
    expect(log).toEqual(['symbol-mcp-server 1.2.3: mainnet via node.test:3001']);
    expect(ctx.network.name).toBe('mainnet');
    await ctx.ensureNetwork();
    expect(fake.requests.map((u) => u.href)).toEqual(['https://node.test:3001/node/info']);
    expect(log).toHaveLength(1);

    const all = await start({
      ...NODE,
      SYMBOL_TIMEZONE: 'Asia/Tokyo',
      SYMBOL_REFERENCE_NODES: 'https://a.test:3001,https://b.test:3001',
      SYMBOL_STATE_DIR: '/var/lib/symbol-test',
    });
    expect(all.log).toEqual([
      'symbol-mcp-server 1.2.3: mainnet via node.test:3001, timezone Asia/Tokyo, 2 reference node(s), state dir /var/lib/symbol-test',
    ]);
  });

  it('starts without a node that cannot be read, and logs the normal line when it answers', async () => {
    let answer: RouteHandler = () => {
      throw new TypeError('fetch failed');
    };
    stubNode((request: Request, url: URL) => answer(request, url));
    const { ctx, log } = await start({ ...NODE, SYMBOL_TIMEZONE: 'Asia/Tokyo' });
    expect(log).toEqual([
      'symbol-mcp-server 1.2.3: started without the node; every tool call asks it again. Cause: could not reach node.test:3001 for /node/info',
    ]);
    // Nothing may use the network before it is verified: that would be a bug in this server.
    expect(() => ctx.network).toThrow(/before it was verified/);
    await expect(ctx.ensureNetwork()).rejects.toThrow(/could not reach/);

    answer = () => jsonResponse(NODE_INFO);
    await expect(ctx.ensureNetwork()).resolves.toMatchObject({ name: 'mainnet', identifier: 104 });
    expect(ctx.network.name).toBe('mainnet');
    expect(log.slice(1)).toEqual([
      'symbol-mcp-server 1.2.3: mainnet via node.test:3001, timezone Asia/Tokyo',
    ]);
  });

  it('does not start with a wrong configuration, and asks no node', async () => {
    const fake = stubNode(NODE_INFO);
    await expect(start({})).rejects.toThrow(ConfigError);
    await expect(start({ SYMBOL_NODE_URL: 'http://node.test:3000' })).rejects.toThrow(ConfigError);
    expect(fake.requests).toEqual([]);
  });

  it('does not start on a node of another network', async () => {
    stubNode(NODE_INFO);
    const log: string[] = [];
    const starting = startServerContext({ ...NODE, SYMBOL_NETWORK: 'testnet' }, '1.2.3', (line) =>
      log.push(line),
    );
    await expect(starting).rejects.toThrow(NetworkVerificationError);
    await expect(starting).rejects.toThrow(
      /^SYMBOL_NETWORK=testnet but node node\.test:3001 is on/,
    );
    stubNode({ ...NODE_INFO, networkGenerationHashSeed: 'F'.repeat(64) });
    await expect(start(NODE)).rejects.toThrow(/unknown network/);
    expect(log).toEqual([]);
  });
});
