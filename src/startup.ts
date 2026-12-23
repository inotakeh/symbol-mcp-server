/**
 * Start-up of the MCP server (index.ts); the CLI check starts through createAppContext instead.
 *
 * Claude Code and Claude Desktop do not start a stdio server again by themselves after it has
 * exited, so a server that stops because the node is down has no tools at the very moment someone
 * asks whether the node is all right. So only a wrong configuration, or a node on a network this
 * server does not serve, stops the start-up. When the node cannot be read, the server starts
 * without it: every tool call asks the node again (AppContext.ensureNetwork, awaited by `execute`
 * in tools/_shared.ts) and answers with the reason until it replies. No tool ever reads a node
 * whose network has not been verified.
 */
import { serverStartupFailureText } from './cli.js';
import { RestError } from './client/rest.js';
import { type AppContext, buildAppContext } from './context.js';
import { SERVER_NAME } from './server.js';

/**
 * Builds the server's context and tries once to verify the node's network. Throws ConfigError and
 * NetworkVerificationError. `log` receives the one line about the node in use, as soon as its
 * network is verified (at once, or later by a tool call), and one line when the server starts
 * without the node.
 */
export async function startServerContext(
  env: Readonly<Record<string, string | undefined>>,
  version: string,
  log: (line: string) => void,
  clock?: () => Date,
): Promise<AppContext> {
  const ctx = buildAppContext(env, SERVER_NAME, version, {
    clock,
    onNetworkVerified: (network) => {
      const { timeZone, referenceNodes, stateDir } = ctx.config;
      const tz = timeZone ? `, timezone ${timeZone}` : '';
      const refs = referenceNodes.length > 0 ? `, ${referenceNodes.length} reference node(s)` : '';
      const state = stateDir ? `, state dir ${stateDir}` : '';
      log(`${SERVER_NAME} ${version}: ${network.name} via ${ctx.rest.host}${tz}${refs}${state}`);
    },
  });
  try {
    await ctx.ensureNetwork();
  } catch (err) {
    if (!(err instanceof RestError)) throw err;
    log(
      `${SERVER_NAME} ${version}: started without the node; every tool call asks it again. Cause: ${serverStartupFailureText(err)}`,
    );
  }
  return ctx;
}
