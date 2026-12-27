import { describe, expect, it } from 'vitest';
import { SERVER_INSTRUCTIONS } from '../../src/instructions.js';
import { uncallableToolNamesIn } from '../removed-tools.js';

describe('server instructions', () => {
  it('stays under 150 words', () => {
    const words = SERVER_INSTRUCTIONS.trim().split(/\s+/);
    expect(words.length).toBeGreaterThan(30);
    expect(words.length).toBeLessThanOrEqual(150);
  });

  it('opens with what the tools are for', () => {
    // A host that loads tools on demand decides from this text whether to look at them.
    expect(SERVER_INSTRUCTIONS).toMatch(/^For questions about the Symbol blockchain \(XYM\): /);
  });

  it('states the read-only contract, the account formats and the tool routing rules', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/Read-only: never accepts a private key or mnemonic/);
    expect(SERVER_INSTRUCTIONS).toMatch(/39-character base32 address/);
    expect(SERVER_INSTRUCTIONS).toMatch(/64-character hex public key/);
    expect(SERVER_INSTRUCTIONS).toMatch(/namespace name/);
    expect(SERVER_INSTRUCTIONS).toMatch(
      /use symbol_harvesting_income, never symbol_transaction_search/,
    );
    expect(SERVER_INSTRUCTIONS).toMatch(/granularity "monthly" or output "csv"/);
    expect(SERVER_INSTRUCTIONS).toMatch(/symbol_account_rank/);
    expect(SERVER_INSTRUCTIONS).toMatch(/symbol_voting_key_status/);
    expect(SERVER_INSTRUCTIONS).toMatch(/symbol_finality_participation/);
    expect(SERVER_INSTRUCTIONS).toMatch(/symbol_delegation_diagnose/);
    // One tool answers both node questions (symbol_node_health was merged into it).
    expect(SERVER_INSTRUCTIONS).toMatch(/node healthy or in sync, symbol_node_status;/);
    expect(SERVER_INSTRUCTIONS).toMatch(/symbol_version_drift/);
    expect(SERVER_INSTRUCTIONS).toMatch(/symbol_network_compare/);
    expect(SERVER_INSTRUCTIONS).toMatch(/symbol_transaction_status/);
    // Gained or lost is a comparison: the mode is part of the route.
    expect(SERVER_INSTRUCTIONS).toMatch(
      /delegators gained or lost, symbol_harvesting_status with mode "compare";/,
    );
    expect(SERVER_INSTRUCTIONS).toMatch(/symbol_holdings_value/);
    expect(SERVER_INSTRUCTIONS).toMatch(/never multiply balance by price/);
    expect(SERVER_INSTRUCTIONS).toMatch(/never recompute/);
  });

  it('names only tools that exist', () => {
    // A route to a tool that was removed or merged sends the model to a tool that does not exist.
    expect(uncallableToolNamesIn(SERVER_INSTRUCTIONS)).toEqual([]);
  });

  it('is a single line of plain text', () => {
    expect(SERVER_INSTRUCTIONS).not.toMatch(/[\r\n\t]/);
    expect(SERVER_INSTRUCTIONS.startsWith('#')).toBe(false);
  });
});
