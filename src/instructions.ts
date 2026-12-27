/**
 * Server instructions, sent to the client in the initialize result (SDK v2 `ServerOptions`
 * option `instructions`). Hosts prepend this text to the model's context for every session, so it
 * stays within 150 words (test/unit/instructions.test.ts) and says only what tool descriptions
 * cannot: what the server is for (a host that loads tools on demand shows the model only their
 * names and this text), what it refuses to do, how to name accounts, and which tool answers the
 * questions models most often route wrongly.
 */
export const SERVER_INSTRUCTIONS = [
  'For questions about the Symbol blockchain (XYM): balances, transactions, harvesting, voting keys, node health.',
  'Read-only: never accepts a private key or mnemonic, never signs or announces transactions.',
  'Accounts: 39-character base32 address, 64-character hex public key, or namespace name (alice) with an address alias.',
  'Harvest rewards are receipts: use symbol_harvesting_income, never symbol_transaction_search; for monthly totals or spreadsheets, pass granularity "monthly" or output "csv".',
  'To value holdings, pass a unit price obtained elsewhere (web search, another MCP, the user) to symbol_holdings_value; never multiply balance by price.',
  'Route by question: rank or rich list, symbol_account_rank; voting key expiry, symbol_voting_key_status; finalization votes signed, symbol_finality_participation; delegated harvesting not working, symbol_delegation_diagnose; delegators gained or lost, symbol_harvesting_status with mode "compare"; node healthy or in sync, symbol_node_status; version behind the network, symbol_version_drift; blocks behind other nodes, symbol_network_compare; transaction went through or failed, symbol_transaction_status.',
  'Report server-computed amounts, dates and counts as returned; never recompute, round or sum them.',
].join(' ');
