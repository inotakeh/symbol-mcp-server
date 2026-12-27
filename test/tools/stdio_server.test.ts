/**
 * The built server, run as an MCP host runs it: src/ compiled with the settings of `npm run build`,
 * started as its own process and spoken to over stdin and stdout. The other tool tests run the
 * sources in this process and never pass through index.ts or serveStdio, so only this file notices
 * a build that does not start, a line on stdout that is no JSON-RPC message (the SDK's client skips
 * such lines, so the messages are read here without it), or a process that outlives its host.
 *
 * The node is a local HTTP server that answers with the routes of the other tool tests. The build
 * goes to a new directory under .tmp/ (git-ignored): dist/ may be in use by an MCP host.
 */
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_NAME, TOOLS } from '../../src/server.js';
import { createFakeFetch, mainnetRoutes } from './harness.js';

type Json = Record<string, unknown>;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  version: string;
};
const SERVER = { name: SERVER_NAME, version };
const CLIENT = { name: 'symbol-mcp-server-tests', version: '0.0.0' };

/** Holds package.json and dist/, as the published package does. */
let packageDir: string;
beforeAll(() => {
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  packageDir = mkdtempSync(join(ROOT, '.tmp', 'stdio-server-'));
  copyFileSync(join(ROOT, 'package.json'), join(packageDir, 'package.json'));
  const outDir = join(packageDir, 'dist');
  execFileSync(process.execPath, [TSC, '-p', 'tsconfig.build.json', '--outDir', outDir], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}, 60_000);
afterAll(() => rmSync(packageDir, { recursive: true, force: true }));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Starts a node that answers with the fixtures; resolves to its host. */
async function startNode(): Promise<string> {
  const fake = createFakeFetch(mainnetRoutes());
  const node = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const response = await fake.fetch(`http://node.test${req.url}`, {
      method: req.method ?? 'GET',
      body: chunks.length > 0 ? Buffer.concat(chunks) : null,
    });
    res.writeHead(response.status, { 'content-type': 'application/json' });
    res.end(await response.text());
  });
  await new Promise<void>((resolve) => node.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    node.closeAllConnections();
    node.close();
  });
  return `127.0.0.1:${(node.address() as AddressInfo).port}`;
}

/** Starts the built server with the environment a host gives it: its own few variables and `env`. */
function startServer(env: Record<string, string>) {
  const child = spawn(process.execPath, [join(packageDir, 'dist', 'index.js')], {
    env: { ...getDefaultEnvironment(), ...env },
  });
  cleanups.push(() => child.kill('SIGKILL'));

  const stdoutLines: string[] = [];
  let stderr = '';
  const waiting = new Map<unknown, (response: Json) => void>();
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  createInterface({ input: child.stdout }).on('line', (line) => {
    stdoutLines.push(line);
    const message = JSON.parse(line) as Json;
    waiting.get(message.id)?.(message);
  });
  const ended = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.on('close', (code, signal) => resolve({ code, signal })),
  );
  const send = (message: Json) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let lastId = 0;

  return {
    stdoutLines,
    stderr: () => stderr,
    ended,
    notify: (method: string) => send({ method }),
    /** Sends a request and resolves to its result; an error, or no answer at all, is thrown. */
    async request(method: string, params: Json): Promise<Json> {
      const id = ++lastId;
      const response = new Promise<Json>((resolve) => waiting.set(id, resolve));
      send({ id, method, params });
      const message = await Promise.race([response, ended.then(() => null)]);
      if (message === null) throw new Error(`the server ended before it answered: ${stderr}`);
      if (message.error !== undefined) throw new Error(JSON.stringify(message.error));
      return message.result as Json;
    },
    /** Closes stdin, which is how a host stops a stdio server. */
    stop() {
      child.stdin.end();
      return ended;
    },
  };
}

describe('the built server over stdio', () => {
  it.each([
    {
      protocol: '2025-11-25 (initialize)',
      hello: 'initialize',
      helloParams: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: CLIENT },
      helloResult: { protocolVersion: '2025-11-25', serverInfo: SERVER },
      afterHello: 'notifications/initialized',
      params: {},
    },
    {
      protocol: '2026-07-28 (server/discover)',
      hello: 'server/discover',
      helloParams: {},
      helloResult: {
        supportedVersions: expect.arrayContaining(['2026-07-28']),
        _meta: { 'io.modelcontextprotocol/serverInfo': SERVER },
      },
      afterHello: null,
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': CLIENT,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    },
  ])('starts, answers a tool call and ends with its host: $protocol', async (era) => {
    const host = await startNode();
    const server = startServer({ SYMBOL_NODE_URL: `http://${host}` });

    const hello = await server.request(era.hello, { ...era.params, ...era.helloParams });
    expect(hello).toMatchObject(era.helloResult);
    if (era.afterHello !== null) server.notify(era.afterHello);

    const { tools } = await server.request('tools/list', era.params);
    expect(tools).toHaveLength(TOOLS.length);

    const call = { name: 'symbol_network_info', arguments: {}, ...era.params };
    const result = await server.request('tools/call', call);
    const structured = result.structuredContent as Json;
    expect(result.isError ?? false).toBe(false);
    expect(structured.summary).toMatch(/mainnet/);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(structured) }]);

    expect(await server.stop()).toEqual({ code: 0, signal: null });
    // stdout carried the three responses and nothing else; the log went to stderr.
    expect(server.stdoutLines).toHaveLength(3);
    expect(server.stderr()).toBe(`${SERVER_NAME} ${version}: mainnet via ${host}\n`);
  });

  it('stops with the reason on stderr when the configuration is wrong', async () => {
    const server = startServer({});
    expect(await server.ended).toEqual({ code: 1, signal: null });
    expect(server.stdoutLines).toEqual([]);
    expect(server.stderr()).toMatch(/^symbol-mcp-server failed to start: .*SYMBOL_NODE_URL/);
  });
});
