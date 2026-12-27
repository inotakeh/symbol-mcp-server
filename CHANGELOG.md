# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- The server starts even when the node cannot be read. Until 0.10.2 a node that was down, or still
  starting, at that moment made the server exit, and Claude Code and Claude Desktop do not start
  it again by themselves: every tool was missing just when someone asked whether the node was all
  right. Now the tools are there, every call asks the node again, and until it replies the answer
  says why it could not be read; after that they work without a restart. stderr says
  `started without the node` and why. A wrong setting, or a node on another network than
  `SYMBOL_NETWORK`, still stops the start-up, and no tool reads a node whose network has not been
  verified. `check` still exits with 3 when the node cannot be read.
- `symbol_delegation_diagnose` warns (`recent_harvest`) when an account that kept harvesting has
  stopped: when the gap since its newest block has a chance below 1 in 10,000 at the pace before
  it. At about 70 blocks a week that is about a day after the stop. Until 0.10.2 one block in the
  window was enough for ok, so a stop could go unnoticed for up to 7 days. The verdict stays
  `active`, as with every other warning.
- Answers are shorter for a host that gives the model the text of an answer: the JSON in the text
  block is on one line, without indentation. The content is the same in 12 to 28% fewer
  characters, depending on the tool, and `structuredContent` does not change.
- `symbol_harvesting_income` with `output: "csv"` sends the `summary`, with the totals, as a second
  text block after the CSV. Until 0.10.2 a host that gives the model only the text showed it a CSV
  without totals. The JSON now has the rows in its `csv` field only: `daily`, `monthly` and
  `receipts`, which are optional fields, are left out, so no row is sent twice. A script that reads
  them should ask for `output: "json"`.
- The `monthly_health_check` prompt asks for last month's rewards with `granularity: "monthly"`, one
  row in place of about thirty. The report uses only the totals.
- The server instructions begin with what the server is for: questions about the Symbol blockchain
  (XYM). A host that loads tools on demand shows the model only the names of the tools and this
  text.
- Errors that only said what went wrong now also say what to do next: a timeout (try once more
  first), an answer over the size limit, a node on an unknown network, and a namespace that points
  at an address without an account.
- README (English and Japanese): how to reach the server list in today's Claude Desktop, where VS
  Code keeps MCP servers now (`.vscode/mcp.json` belongs to its Local harness, which it plans to
  remove in February 2027), the path of the Cline CLI's settings, and how to check the connection
  in Claude Code.

### Fixed

- `symbol_harvesting_status` no longer says that the main accounts behind the remote keys cannot be
  identified. They can, and the note now says how: `symbol_account_get` with the key shows the
  main account's public key in `supplementalPublicKeys.linked`.
- `symbol_harvesting_income` for the network's fee sink account: the summary names the network's
  share of each block, where it reported every block as "not recognised" and every statement as a
  share split that does not match. `unknownStatements` no longer counts those statements. The
  other fields and the CSV columns are the same: they have no kind for this share and count it as
  unknown.
- `symbol_delegation_diagnose` no longer warns that the configured node's own main account has sent
  no delegation request (`delegation_request_found`) while the node has its linked key unlocked. A
  node harvests for its own main account without one.
- Transaction details (`symbol_transaction_get`, `symbol_transaction_search`) accept an amount, a
  duration, a supply delta or a mosaic restriction value only when it fits in 64 bits: at most 20
  digits, and at most 18446744073709551615. 0.10.2 set this limit for the numbers the node sends
  as decimal strings, but these fields of a namespace registration, a mosaic definition, a mosaic
  supply change or revocation, a hash lock, a secret lock and a mosaic restriction were left out:
  they were accepted with any number of digits and shown as sent, so one such number could add
  millions of digits to an answer (the server kept answering: these numbers are not formatted). A
  transaction with such a value is now shown with the cleaned fields of kind `other`, where the
  value is cut at 256 characters like any other text from the node.

## [0.10.2] - 2026-10-19

> No MCP host restart is needed after upgrading: the tool and prompt definitions are the same as
> in 0.10.1. `check` can exit 1 or 2 where it exited 0 or 1: when the node answers with a number
> that does not fit in 64 bits, the item that reads that answer fails (`node_health` warns).

### Changed

- A number the node sends as a decimal string (a height, a timestamp, an amount, a supply, a
  duration, an importance or a fee) is refused when it does not fit in 64 bits: more than 20
  digits, or above 18446744073709551615. As for any other answer of an unexpected shape, the tool
  then says that the node returned an unexpected response shape, and `symbol_node_status` (with
  the `node_health` item of `check`) counts that request as failed, so the checks that need it are
  unknown. 0.10.1 accepted any number of digits: such an amount was formatted as sent, and such a
  timestamp was reported as a time that cannot be shown as a date.

### Fixed

- A node can no longer keep the server busy with an amount of millions of digits. The schema of
  the node's amounts and supplies did not limit their number of digits (it does now, see Changed),
  and the summaries of `symbol_account_rank`, `symbol_holdings_value` and the month lines of
  `symbol_harvesting_income` inserted their thousands separators with a regular expression that
  went back over the digits from every position, in time that grew with the square of their
  number; `symbol_holdings_value` removed the trailing zeros of an unrounded value in the same way.
  While that ran, the server answered no tool. Both now take time in proportion to the number of
  digits, and every output is the same as before.

## [0.10.1] - 2026-10-13

> No MCP host restart is needed after upgrading: the tool and prompt definitions are the same as
> in 0.10.0. With `check --cert`, when the node's `/node/info` cannot be read at start-up, the
> report is now printed on stdout; the exit code is 3 as before. With `--account`, `check` can exit
> 2 where it exited 0 or 1: when a block timestamp that the average block time is measured from is
> no valid time, the `voting_key_status` item fails. An entry of `SYMBOL_REFERENCE_NODES` that ends
> with `?` or `#` now stops the server and `check` at start-up with a configuration error (0.10.0
> accepted such an entry): remove the character.

### Added

- README (English and Japanese): a "Privacy Policy" section, right after "Security". It says in
  one place what the server and `check` send and who receives it (the node in `SYMBOL_NODE_URL`,
  the reference nodes; the maintainer receives nothing), what is kept on disk (the snapshot files
  under `SYMBOL_STATE_DIR`), what is written to stderr, what `check --cert` reads and reports, and
  what lies outside the server (the MCP host, the provider of the model, npm and GitHub). The
  first item of "Choosing a node" is corrected with it: it said that the public keys and namespace
  names you ask about are sent to `SYMBOL_NODE_URL`, while an account given as a public key is
  asked for by its address and a namespace name is sent as its id (the new section names the one
  tool that sends a public key). The requests the server sends do not change.
- npm keywords: `mcp-server`, `symbol-blockchain`, `catapult`, `harvesting` and `voting-node`, so
  that searches for these words find the package.

### Changed

- `check --cert` now judges the certificate files also when the node's `/node/info` cannot be read
  at start-up (the node does not answer, times out, or answers with an error or a redirect).
  Until now only the lines on stderr were printed then. The report is printed as text or JSON,
  with `--quiet` too: `ERROR` as the verdict, exit code 3 as before, `unknown` as the network, the
  five items that ask the node skipped with the reason
  `/node/info could not be read at start-up, so this check did not run`, and the `certificate`
  item with the line of each file. The first stderr line then ends
  `so no check of the node could be made.` instead of `so nothing was checked.`. The limit of 120
  seconds is not applied to this report: no further request is made, and the files are only read,
  up to 1 MiB each. Nothing changes without `--cert`, or for a configuration error (an
  environment variable that is missing or not valid, a node on the wrong network): stdout stays
  empty. The keys of the JSON report, the requests sent and the MCP tools do not change.
- The error for an endpoint the node does not serve now gives the possible causes and the fix:
  `Node <host> does not provide the endpoint <path> (no such route), …`. It used to call this
  "likely a bug in symbol-mcp-server". It now says that the node may run Light REST, which serves
  only a few `/node` and `/chain` endpoints, or a catapult-rest version without the endpoint, and
  to set `SYMBOL_NODE_URL` to the REST URL of an up-to-date API node; it is a bug to report only
  when such a node answers this way. `check` shows the same sentence as the hint of an item that
  could not run. The README (English and Japanese) has a row for this error under Troubleshooting
  and a new item under "Choosing a node": the server needs the REST API of an API node, and Light
  REST, by the list of endpoints in its README in the Symbol repository
  (`client/rest/README_LIGHT.md`), is not enough. The tool and prompt definitions do not change.
  This follows from reading that README, the upstream REST source and this server's code; it was
  not tried against a node that runs Light REST.

### Fixed

- README (English): the opening sentence still said that the server has 22 tools. It has 20 since
  0.10.0, as the "Tools" section and the Japanese README already said.
- A time that cannot be shown as a date no longer ends in "Unexpected internal error … Retry",
  which did not say what was wrong. The REST client accepts any digits for a timestamp, and a
  height or an epoch far enough from the current one gives an estimated date beyond the last date
  JavaScript knows (year 275760). The tools that meet such a value (`symbol_transaction_get`,
  `symbol_transaction_search`, `symbol_delegation_diagnose`, `symbol_harvesting_income`,
  `symbol_time_convert`, `symbol_voting_key_status`, `symbol_namespace_get`, `symbol_mosaic_get`,
  `symbol_network_info`) now say what happened and what to do: ask for the other items when one
  transaction, account, namespace or mosaic is concerned, or use another node when every call
  fails. The reply quotes no value from the node; the details are written to stderr, on a line
  `symbol-mcp-server: unusable time from node <host>: …` (it was
  `symbol-mcp-server: unexpected internal error: …`). The call still fails as a whole, and no
  output field changes.
- `symbol_transaction_status` names the transaction whose deadline cannot be shown as a date (the
  first 8 characters of its hash, and its group) and says to ask again without it, where the whole
  batch failed with "Unexpected internal error".
- `symbol_time_convert` answers a `timestamp`, `height` or `epoch` too large to give a date with an
  input error that gives the current value, instead of "Unexpected internal error". Its input
  schema does not change.
- The average block time is no longer measured from a block timestamp that is no valid time.
  `symbol_voting_key_status`, `symbol_time_convert`, `symbol_delegation_diagnose` and, for a
  namespace or a mosaic that expires, `symbol_namespace_get` and `symbol_mosaic_get` then fail
  and say that the node returned a time that cannot be shown as a date (the text of the entry
  above that begins "A time that cannot be shown as a date"); before, the value distorted the
  estimate, or the target block time was used in its place without notice. `check --account`
  reads the voting key through `symbol_voting_key_status`, so its `voting_key_status` item then
  fails (exit code 2) where it could be ok before.
- `check`: when the `voting_key_status` item meets such a time, its detail says so and its hint
  says what to do (the detail was "could not run: internal error").
- A node URL that ends with `?` or `#` (an empty query or fragment) is refused at start-up like
  any other query or fragment: `SYMBOL_NODE_URL must not contain a query string or fragment`, and
  the same for an entry of `SYMBOL_REFERENCE_NODES`. Until now such a URL was accepted with the
  `?` or `#` kept, so the path of every request to that node ended up in the query or the
  fragment, and the node was asked only for the path of the URL itself (`/` when the URL has
  none). Every other URL is handled as before.

## [0.10.0] - 2026-10-07

> **After upgrading, restart your MCP host (Claude Desktop, Claude Code and others).** This release
> removes two tools and changes the arguments and output of others: `symbol_node_health` is merged
> into `symbol_node_status`, and `symbol_harvester_watch` into `symbol_harvesting_status`, which no
> longer takes an `account`; `symbol_transaction_get` has the new status `failed` and the output
> field `failure`. 22 tools become 20. MCP clients offer the tools of the list they cached and
> check results against it, so a host that keeps the old list can call a tool that no longer exists
> and reject the new results until it restarts. The **Breaking** entries below say what to call
> instead. The `check` command keeps its item ids.

### Added

- `check --cert <path>` (repeat it for each copy) adds a `certificate` item that reads the node's
  certificate files on the machine it runs on: fail when a certificate has expired or has fewer
  than 7 days left, warn with fewer than `--cert-warn-days` (default 30) or when the files are not
  copies of one certificate, as after a renewal that updated the node's file but not the REST
  gateway's copy. A PEM private key passed by mistake (a file whose content contains
  `PRIVATE KEY`) is refused without being parsed, and only the path, expiry date, days left,
  SHA-256 fingerprint and common name are reported. Without `--cert` the report lists the item as
  skipped. With `--format json`, `checks` now has 6 entries instead of 5: `certificate` is always
  included, and is `skip` without `--cert`. The MCP tools and their definitions do not change.

### Changed

- **Breaking: `symbol_node_health` is merged into `symbol_node_status`.** Models mixed the two up
  ("is my node healthy?" and "is it in sync?"), and each gave half an answer. One call now gives
  both: `symbol_node_status` returns the verdict (`healthy` / `degraded` / `unhealthy`) and the
  seven checks of `symbol_node_health`, with the same ids, order, thresholds and wording, next to
  the node's identity, heights, peer count and `sync.synced`. Call `symbol_node_status` wherever
  you called `symbol_node_health`; it takes the same optional `format`.
  - Coming from `symbol_node_health`: `verdict`, `checks`, `storage` and `time` are unchanged, and
    `notes` starts with the same three notes. `node` and `chain` have more fields (`friendlyName`,
    `host`, `port`, `rolesRaw`, `versionRaw`, `nodePublicKey`; `finalizationPoint`). `network` is
    no longer the network name as a string but `{ name, identifier, matchesConfiguredNetwork }`,
    what the node reports now (null when `/node/info` failed). The summary no longer starts with
    `node health: …`.
  - Coming from `symbol_node_status`: it has the new argument `format` and still works without
    arguments. `health { apiNode, db, healthy }` and `warnings` are removed: the `api_node` and
    `db` checks say what `health` said, the `chain_tip_age` check what the sync warning said, and
    what no check says (the node reports another network than at start-up; `/node/peers` did not
    answer) is an entry of `notes` and a line of the summary. A request that fails no longer fails
    the whole call: its check is `unknown`, and `node`, `network`, `chain` or `peers` is null.
    `sync.synced`, `sync.latestBlockTime` and `sync.ageSeconds` are null when the latest block
    could not be judged; `synced` used to be true or false only. The summary still starts with
    the configured host, and its first line now gives the verdict and the sync state.
  - `check` is unchanged: the item id stays `node_health`, with the same text and the same JSON.
    It now reads the verdict of `symbol_node_status`, which also asks the node for `/node/peers`
    (the peer count is reported, never judged).
  - The descriptions of `symbol_version_drift` and `symbol_network_compare`, and the server
    instructions (`node healthy or in sync, symbol_node_status`), route both questions to
    `symbol_node_status`. The advice of `symbol_version_drift` for a node without usable peers
    names that tool only.
  - The `monthly_health_check` prompt makes one call where it made two. The
    `voting_key_renewal_checklist` prompt stops when `synced` is null as well (the sync could not
    be judged, which it reports as such and not as a node that is behind), and lists the verdict
    and the checks that are not ok under its open items.
- **Breaking: `symbol_harvester_watch` is merged into `symbol_harvesting_status`, which no longer
  takes an `account`.** Models mixed up the tool that lists the harvesters unlocked on the node,
  the tool that compares that list with the last snapshot, and the diagnosis of one account. Now
  `symbol_harvesting_status` is about the node only, with the arguments `mode` and `format`:
  `current` (the default) counts the unlocked harvesters and gives the harvesting limits, and
  `compare`, `compare_and_save` and `save_only` do what they did in `symbol_harvester_watch`. The
  output has the same fields in every mode. 21 tools become 20.
  - Coming from `symbol_harvester_watch`: call `symbol_harvesting_status` with the same `mode` and
    `format`. **Pass the mode**: `symbol_harvester_watch` compared and saved by default, and
    `symbol_harvesting_status` without a mode compares nothing and stores nothing. The output
    keeps `mode`, `current`, `comparison`, `history`, `saved`, `stateFile` and `notes`, and the
    one-line summary; `node.publicKey` is now `node.nodePublicKey` (it is the node's
    `nodePublicKey`, not the key that `symbol_node_status` calls `node.publicKey`), and `limits`
    is new. The snapshot files are the same: their name, shape and directory do not change, so
    snapshots saved before the upgrade are compared as before.
  - Coming from `symbol_harvesting_status`: `account` is removed. For one account (is its linked
    key unlocked on the node, is its balance within the limits), call
    `symbol_delegation_diagnose`: its checks `unlocked_on_node` and `balance_in_range` answer
    that. It judges `unlocked_on_node` only when the account's node key is the `nodePublicKey` of
    the configured node; where it cannot, compare the linked key from `symbol_account_get` with
    `current.keys`. `node.unlockedCount` is now `current.count`, and `node.unlockedPublicKeys` is
    `current.keys`, listed only with `format: "detailed"` (upper case, each key once, ascending);
    `accountResolution` and `account` are gone. New are `mode`, `node.nodePublicKey`,
    `current.takenAt`, `current.height` and the snapshot fields, which are null or false in the
    default mode. The default call now also reads `/node/info` and `/chain/info`, and its summary
    has two lines: the count, then the limits.
  - `check` is unchanged: the item id stays `harvester_watch`, with the same text and the same
    JSON, and a run still appends one snapshot under `SYMBOL_STATE_DIR`.
  - The description of `symbol_delegation_diagnose` and the server instructions
    (`delegators gained or lost, symbol_harvesting_status with mode "compare"`) route to the
    merged tool, and the `monthly_health_check` prompt calls it with mode `compare_and_save`.
    `--help` and the READMEs describe `SYMBOL_STATE_DIR` as the directory of
    `symbol_harvesting_status`.
- `symbol_transaction_get` reports a transaction the node rejected as `failed`, with the node's
  validation code and its meaning in the new output field `failure` (`{ code, codeMeaning }`, null
  for every other status), instead of `not_found`. Before, a rejected transaction and an unknown
  hash both came back as `not_found`, so asking this tool "did my transaction go through?" got the
  advice to check the hash and the network. The tool still reads the confirmed, unconfirmed and
  partial groups first and sends the same requests for a transaction it finds there; only for a
  hash in none of them does it ask the node for the status (one more request). A failure of that
  request is an error, not `not_found`. `status` has the new value `failed`, and the `not_found`
  summary now says that the node has no failed status for the hash either.
  `symbol_transaction_status` stays the tool for "did it go through, and why not": one request,
  the deadline, up to 20 hashes.
- The descriptions of `symbol_voting_key_status` and `symbol_finality_participation` now point to
  each other in their second sentence: the first tool says when a voting key expires, the second
  whether the key actually signs the finalization votes. The description of
  `symbol_voting_key_status` starts with what it does ("List every voting key …"). Only this
  descriptive text changes; no argument or output field is added or removed.
- Dependencies: `@modelcontextprotocol/server` 2.1.0 (from 2.0.0) and `zod` 4.6.5 (from 4.6.1).
  This update changes no tool or prompt definition.

### Fixed

- A node time or a latest block timestamp that is no valid time, or a chain height that is no
  valid number, failed `symbol_node_health` and `symbol_node_status` with "Unexpected internal
  error". The REST client accepts any digits for these fields, so a node can send a value beyond
  the last date or the last safe integer JavaScript knows. `symbol_node_status` now answers: the
  check that needs the value is `unknown` (`clock_skew` for the node time, `chain_tip_age` for
  the block timestamp, and `storage_consistent`, `finalization_lag` and `chain_tip_age` for a
  height, with `chain` null), the fields concerned are null, and `sync.synced` is null when the
  latest block cannot be judged. `check` reports such a node as a warning of its `node_health`
  item (exit 1) where it reported "could not run: internal error" (exit 2). The other tools that
  convert such a timestamp still fail on it, as before.

## [0.9.3] - 2026-09-29

> No MCP host restart is needed after upgrading: the tool and prompt definitions differ from 0.9.2
> only in descriptive text (11 descriptions of 8 tools), and no argument or output field is added
> or removed. `check` can now exit 1 or 2 where it exited 0: for a node whose chain has stopped, and
> with `--account`, for an account whose balance is below `minVoterBalance`.

### Fixed

- `symbol_node_health` called a stalled node healthy. A node that stops following the chain (a
  stopped server, broker or database process, or lost peers) keeps answering `/node/health` with
  up/up, its database block count and finalized height stop together with its height, and its
  clock keeps running, so all six checks stayed ok. A seventh check, `chain_tip_age`, compares the
  time of the latest block with this machine's clock (one more request, for that block): warn
  beyond 10 target block times (5 minutes on mainnet), fail beyond 30 (15 minutes), and unknown,
  so `degraded`, when the chain height or that block cannot be read. `check` maps this tool's
  verdict, so for such a node its `node_health` item is now warn or fail where it was ok, and the
  command exits 1 or 2 where it could exit 0. The tool description now names the seventh check.
- `symbol_node_status` counts a node as not synced when its latest block is older than 10 target
  block times, read from the network properties, instead of a fixed 5 minutes, using the same
  function as `chain_tip_age`. On mainnet that is still 300 seconds, so the answer is the same
  there; the tool description says so. Only these two descriptions change for this fix; no
  argument or output field is added or removed.
- `check --account` judged the voting item on the keys alone, so it could report ok for an account
  whose balance is below `minVoterBalance`, although `symbol_voting_key_status` warns that such an
  account cannot vote. The item now fails, so `check` exits 2, also when a successor key is
  registered, with the tool's warning about the balance as the hint. When every voting key slot is
  taken, the status of the item does not change, but the hint of a warn or fail adds the tool's
  warning about the slots, since a new key needs a free slot, unless a successor key is already
  registered. The MCP tools and their definitions do not change.
- `symbol_fee_estimate` told callers to count 1 byte per message character and left out the
  message's type byte, so its own example (a 20-character message, 197 bytes) did not add up, and
  a Japanese message (3 bytes a character in UTF-8) came out about 17% too small: 196 bytes instead
  of 237 for 20 characters. The description of `transactionSizeBytes` now counts a transfer as 160
  bytes, 16 per mosaic and a plain message as 1 type byte plus its UTF-8 bytes, with worked
  examples, and says that an encrypted message is larger and that the count is not for aggregate
  transactions; `sizeAssumption` and the summary say how the size was counted. The fees for a
  given size do not change.
- Descriptions corrected to match what the tools do (text only):
  - `symbol_voting_key_status` lists every warning it gives: no active key, an active key expiring
    within 45 days with no successor registered without a gap, a balance below
    `minVoterBalance`, and every key slot taken while an expired key holds one or the renewal is
    not done (it named only the first two).
  - The account arguments of `symbol_voting_key_status`, `symbol_harvesting_status` and
    `symbol_transaction_search` say that a 48-character hex address is accepted, as those of the
    other tools do; all of them answer it as they answer the base32 address.
  - `symbol_delegation_diagnose`: the tool description and `format: "detailed"` promised a hint on
    every check, but an unknown check that could not be made, because of an earlier result or
    missing data, has none.
  - `symbol_holdings_value`: `price.source` and `price.asOf` were described as the arguments "as
    given"; they are cleaned like chain strings, null when nothing is left, and `priceAsOf` must
    parse as a date.
- `--help`, the error for an `http://` URL, the MCP Registry entry and the `.mcpb` settings name
  `[::1]` next to `localhost` and `127.0.0.1`; it was already accepted. `--help` also says that
  `symbol_version_drift` reads the reference nodes, as `symbol_network_compare` does.

## [0.9.2] - 2026-09-29

> No MCP host restart is needed after upgrading: the tool and prompt definitions differ from 0.9.1
> only in one word of the `symbol_voting_key_status` description ("within 45 days"), and no output
> field is added or removed.

### Changed

- `symbol_voting_key_status` warns about an active voting key with no successor from 45 days
  before its expiry, instead of 30. A check run once a month is at most 31 days apart, so every
  monthly run now sees the warning at least once, 14 days before expiry at the latest, before the
  recommended renewal window opens; with 30 days, a run 30.5 days out saw nothing and the next
  one came after the window had closed. `check --account` gets the tool's warning as its hint for
  a `--warn-days` of up to 45 (it was 30); its own judgment by `--warn-days` does not change. The
  tool description says 45 days; only that text changes in the definitions, so there is no need
  to restart the MCP host.

### Fixed

- README (English and Japanese) corrected to match the server: the `summary` answers in its first
  line and may add detail lines, and `symbol_harvesting_income` with `output: "csv"` puts CSV in the
  text; account arguments also take a 48-character hex address; `http://` is accepted for `[::1]`
  as well; the binary has the `check` subcommand besides `--help` and `--version`; the
  `symbol_harvesting_income` row lists `output`; the `monthly_health_check` row follows the prompt;
  the limit of 4 concurrent requests is per node; from 0.8.0 on a GitHub Release carries three
  files, the `.mcpb` included; and a release waits for the maintainer's approval before its checks
  and tests run.
- README (Japanese) corrected to match the server: the `symbol_holdings_value` row said that
  `priceSource` and `priceAsOf` are echoed as given; they are cleaned like chain strings before
  they are echoed, and `priceAsOf` is only checked to be a date.
- `symbol_voting_key_status`: with every voting key slot taken and no expired key among them, the
  warning told the operator to unlink an expired key, and it did so even when a successor key was
  already registered without a gap, so there was nothing to do. Now full slots with an expired key
  keep that advice; full slots with no expired key warn only when the renewal is not done (the key
  that stays active longest has no successor without a gap, the rule `check` uses), and then say
  that no slot is free, without advice to unlink.
- `symbol_network_compare`: with reference nodes configured but none of them answering on the
  configured network, the summary said "in sync (0 blocks behind the best node)", because the own
  node was then the only node compared. It now says that it could not compare and why (how many
  did not answer, how many are on another network), lists each reference with its failure, and
  notes that `heightBehindBest` 0 and `lagging` false in the structured output then compare the
  own node with itself only. When only some reference nodes answer, the first line names the
  ones that could not be compared, and a node on another network no longer gets a behind marker
  such as `(--4,236,319)`. This applies while the own node answers; when it does not, the first
  line says so, as before. The output fields are unchanged.
- The prompts follow the tools' own judgments instead of rules written into their text.
  `voting_key_renewal_checklist` step 1 said that with no free slot an expired key has to be
  unlinked, even when none had expired; it now reports the warnings of `symbol_voting_key_status`
  as worded, step 4 asks for an unlink only when such a warning calls for it, and step 5 reports
  the warnings still returned after the renewal instead of expecting an expired key to have been
  unlinked. `monthly_health_check` step 6 put any key expiring within 30 days at the top, even
  with a successor already registered without a gap; it now puts the tool's warnings at the top
  and adds none of its own. In both prompts, when `symbol_network_compare` says it could not
  compare, the sync against the network is reported as not confirmed, whatever the numbers say,
  and the operator is asked to check `SYMBOL_REFERENCE_NODES` and that those nodes are
  reachable. `monthly_health_check` no longer asks the model to work out a daily average of the
  harvest income. Only the prompt texts change: `prompts/list` is the same.

### Security

- A 64-character hex account argument is taken as a public key, but it may be a private key
  pasted by mistake. Every tool that takes an account, and `check --account`, now turns the public
  key into its address on this machine and asks the node for that address, so a private key pasted
  by mistake no longer reaches the node, and no error message quotes the value in full. Before,
  the value went into the request path (`/accounts/<key>`), so the node received it; and when that
  request timed out, got an HTTP error, a redirect, an unexpected or oversized answer, or a missing
  route, the error message and the `check` output quoted it in full (only "not found" masked it).
  The answers are the same as for the address. Once the node has returned the account, its public
  key is public chain data: `symbol_delegation_diagnose` still searches the delegation request by
  it, as for an address, and an error of that search now shows only its first 8 characters.
- In summaries, text written by others can no longer pose as the server's own words. A transfer
  message was shown in quotes that it could close itself (`untrusted message: "thanks"; fee 0 …`),
  and `symbol_node_status` began its summary with the node's friendlyName. Now such text is shown
  after a label as a JSON string, with quotes and backslashes escaped: transfer messages, the
  friendlyName and host a node reports (line 1 of `symbol_node_status` now starts with the
  configured host), `/node/health` statuses other than `up` and `down`, transaction status codes
  outside the documented list, and the `priceSource` and `priceAsOf` of `symbol_holdings_value`
  (`source "…"`, `as of "…"`). Alias and namespace names stay as they are when they fit the
  namespace grammar, which has no space or quote, and are quoted after a label otherwise
  (`alias "…"`, or `Namespace "…"` in `symbol_namespace_get`). Only the summary changes; every
  other output field keeps the plain cleaned text.

## [0.9.1] - 2026-09-25

### Changed

- A 404 that means the node has no such route (catapult-rest's `"<path> does not exist"`) is now
  an error in every tool, not "not found". Tools that read a 404 as an answer (no multisig entry,
  no such transaction, no proof for an epoch, an unknown namespace or mosaic) still do so when the
  node says the resource does not exist, but a request to an endpoint the node does not serve can
  no longer pass as a normal answer. That is how the `symbol_account_get` multisig bug below went
  unnoticed. The error says the node does not provide the endpoint, and that this is a bug in
  symbol-mcp-server or a catapult-rest version without it. The node's response text is not
  quoted.

### Fixed

- `symbol_account_get` never reported multisig settings. It asked the node for
  `/accounts/{address}/multisig`, a route catapult-rest does not serve, and read the node's 404 as
  "not a multisig account", for every account. It now asks `/account/{address}/multisig` (the
  documented route) and tells the two sides of a multisig apart: a multisig account shows
  `multisig M-of-N` in the summary, and an account that cosigns for others shows `cosignatory of N
  multisig accounts` instead of being reported as a 0-of-0 multisig. The `multisig` output field
  keeps its shape. Affected every release up to and including 0.9.0.
- `symbol_delegation_diagnose`: the `recent_harvest` check counted the harvest fee receipts it
  could not classify as if the account had harvested them. For a block whose fee split did not
  match the network's shares, an operator that is its own node's beneficiary was counted twice,
  and a block that only paid the account the beneficiary share (a delegator's block) was counted
  as harvested. The check now counts the harvester-share receipts only, one per block the
  account harvested, through the same aggregation as `symbol_harvesting_income`. Blocks whose split
  is not recognised are named in the check's detail and not counted. When they are the only
  blocks found, the check is unknown (the verdict becomes cannot_verify if nothing fails), not ok.
  The note shown when the 20-page limit is reached now says what it read: the newest 2,000
  statements (blocks in which the account received a fee as harvester or as beneficiary), so the
  count is a lower bound. `recentHarvest.receipts` keeps its name and shape; its description
  says what it counts.

## [0.9.0] - 2026-09-25

> **After upgrading, restart your MCP host (Claude Desktop, Claude Code and others).** This release adds
> output fields: `invisibleCharactersRemoved` on 17 tools, `sample.unknownVersion` in
> `symbol_version_drift`, and `blocks`, `blocksHarvested` and `blocksBeneficiaryOnly` in
> `symbol_harvesting_income`. The published output schemas do not allow extra fields, and MCP clients
> check results against the tool list they cached, so a host that keeps the old list can reject the
> new results until it restarts.

### Added

- `invisibleCharactersRemoved`, the last output field of the 17 tools that show text written by
  others (node strings, alias and namespace names, transfer messages, metadata values,
  `priceSource` and `priceAsOf`): how many control, format, lone surrogate and tag characters were
  removed from that text in this answer. When it is above 0 the summary ends with a line saying so.
  A value used several times, such as the currency alias, counts once per call, and text that the
  answer does not show is not counted. Tabs and line breaks turned into spaces are not counted
  either; hidden characters are counted over the whole value, also where a length limit then cuts
  the text. The other five tools (`symbol_address_parse`, `symbol_finality_participation`,
  `symbol_time_convert`, `symbol_network_compare`, `symbol_harvester_watch`) show no such text and
  have no such field. The published output schemas do not allow extra fields, and MCP clients
  check results against the tool list they cached, so restart the MCP host after upgrading.
- `symbol_version_drift`: `sample.unknownVersion`, the peers and reference nodes that report version
  0 (0.0.0.0), which are counted apart from the distribution (see Fixed). A new output field too:
  restart the MCP host after upgrading.
- `symbol_harvesting_income` counts blocks as well as receipts, in `totals`, `daily[]` and
  `monthly[]`: `blocks` (blocks in which the account received a receipt), `blocksHarvested` (blocks
  it harvested; always equal to `receiptsHarvester`) and `blocksBeneficiaryOnly` (blocks another
  account harvested that paid it only the beneficiary share, typically delegators of its node). An
  operator that is its own node's beneficiary gets two receipts for each block it harvests, so the
  beneficiary receipts are not a count of delegators' blocks; these fields are. The daily and
  monthly CSV get the same three counts as the columns `blocks`, `blocks_harvested` and
  `blocks_beneficiary_only`, appended at the end: the existing columns keep their positions. The
  receipt CSV is unchanged. New output fields: restart the MCP host after upgrading.
- `docs/RELEASING.md`: the release procedure (release PR, tag, approval, the `publish` and
  `github-release` jobs, checking the release, the MCP Registry, what to do when a step fails),
  backfilling an older GitHub Release, and where to read the OpenSSF Scorecard results. The
  docs-sync test also checks that `package-lock.json` carries the version of `package.json`, as it
  already did for `server.json`.
- The release workflow publishes `server.json` to the MCP Registry itself, in a new `registry` job
  that starts once npm has the version, alongside the GitHub Release. It waits until npm shows the
  version with the `mcpName` that the Registry checks, runs one pinned `mcp-publisher` release
  checked against its SHA-256, and logs in with the job's GitHub OIDC token, so no Registry token
  exists. Before anything is installed or published, the `publish` job now checks that the tag,
  `package.json`, `package-lock.json` and `server.json` carry one version, that `server.json` names
  this npm package and its `mcpName`, and that `CHANGELOG.md` has the version's section
  (`scripts/release-check.mjs`, which maintainers can also run before tagging).
  `scripts/wait-for-npm.sh` is the wait that the new job and `scripts/release-assets.sh` share.
  `docs/RELEASING.md` describes the job and keeps the manual Registry steps for when it fails.
- README (English and Japanese): the bundle (.mcpb) does not start without the node URL, and
  changed settings are best tried in a new conversation; how to pass environment variables to the
  MCP Inspector (`-e KEY=VALUE`); public nodes may limit requests, with a
  Troubleshooting row for HTTP 429 and 503. `CONTRIBUTING.md`: the same Inspector command, and
  that the Claude Code hooks need Python 3 while contributing by hand needs none of `.claude/`.
- `symbol_holdings_value`: optional argument `decimals` (an integer from 0 to 12) to round
  `value.amount` to, and the outputs `value.roundingDecimals` (the decimals used, or null when not
  rounded) and `value.decimalsSource` (`caller`, `currency`, `none` or `rounds_to_zero`). The
  summary gets a second line that says how the amount was rounded, or why it was not.

### Changed

- Tabs and line breaks in untrusted text (transfer messages, metadata values, names, what a node
  reports about itself, `priceSource` and `priceAsOf`) now become one space instead of being
  removed, so the words on either side no longer run together: `a<LF>b` was `ab` and is now
  `a b`. Runs of spaces become one space and the ends lose their spaces; ideographic and no-break
  spaces are kept as written. This covers TAB, LF, VT, FF, CR (a CRLF pair gives one space), NEL
  and the line and paragraph separators. A `/node/health` status is still judged after cleaning,
  so `up` followed by a line break is still up. A value cut to a length limit no longer ends with
  a space before the "…".
- What is distributed or documented no longer names real nodes or transactions: `--help` points to
  https://nodewatch.symbol.tools/ and `https://<node-host>:3001` instead of listing two public
  nodes, the `transactionHash` argument of `symbol_transaction_get` describes the format instead of
  quoting a hash, and the README, DESIGN-BRIEF and live integration test usage examples use
  placeholders. The test fixtures and harness and the evaluation cases keep their public data.
- The descriptions of the tools that are easy to mix up now start with the question each one
  answers and name the tool for each neighbouring question in their second sentence:
  `symbol_node_status` (sync), `symbol_node_health` (service health), `symbol_version_drift`
  (version behind) and `symbol_network_compare` (blocks behind other nodes);
  `symbol_transaction_get` (contents) and `symbol_transaction_status` (went through or failed);
  `symbol_harvesting_status`, `symbol_harvester_watch`, `symbol_delegation_diagnose`,
  `symbol_harvesting_income` and `symbol_account_get`. `symbol_harvesting_income` still tells the
  model to use it for every harvest income question and not `symbol_transaction_search` or a
  browser. The server instructions now also route node sync, blocks behind other nodes and
  transaction status. Tool names, arguments and outputs are unchanged.
- The `symbol_harvesting_income` summary counts blocks: the first line says how many blocks the
  receipts come from and calls the shares receipts ("harvester share … in 9 receipts" instead of
  "harvester … in 9 blocks"), a new second line splits the blocks into those the account
  harvested and those others harvested that paid it only the beneficiary share, and says how many
  beneficiary receipts come from its own blocks, and each monthly line starts with the block
  counts, including the blocks whose share split was not recognised, so that they add up. The
  tool description and the notes no longer define beneficiary as blocks others
  harvested: it is the share paid to the account the harvesting node names as beneficiary, which
  includes the account's own blocks when it is its own node's beneficiary.
- The `monthly_health_check` prompt reports last month's blocks as two separate items: the blocks
  the account harvested itself (`totals.blocksHarvested`) and the blocks of delegators or other
  accounts that paid it only the beneficiary share (`totals.blocksBeneficiaryOnly`). It also tells
  the model that the beneficiary receipts are not a count of delegators' blocks.
- The `delegatedHarvesting.note` of `symbol_account_get`, and the summary of
  `symbol_harvesting_income` for a period without receipts, send the question whether an account's
  harvesting works to `symbol_delegation_diagnose`, as the tool descriptions do. They pointed to
  `symbol_harvesting_status`, which only lists what the configured node has unlocked.
- `symbol_holdings_value` rounds to the digits Intl (Unicode CLDR, as bundled with the Node.js that
  runs the server) gives the currency, instead of 0 for JPY and KRW and 2 for everything else:
  KWD and BHD now keep 3 decimals and CLF 4. A code Intl does not know (BTC, USDT, ETH) is no
  longer rounded to 2 decimals, so a small amount no longer shows as 0.00, and a non-zero value
  that would still round to 0 (a small XAU amount at the 2 digits CLDR gives gold) is shown
  unrounded as well. Rounding is still half up. CLDR differs from ISO 4217 for a few codes (HUF,
  IDR, IQD and IRR have 0 digits in CLDR; ISO 4217 gives IQD 3 and the others 2), and the digits
  come from the Node.js that runs the server; pass `decimals` to fix them.
- Untrusted text (transfer messages, metadata values, namespace and alias names, and the strings a
  node reports about itself) is stripped of every Unicode control (Cc) and format (Cf) character,
  line and paragraph separators, lone surrogates and the whole tag block U+E0000 to U+E007F, whose
  characters people cannot see but language models can read. Newly removed are the soft hyphen, the
  Arabic letter mark, tag characters and the other format characters that were not on the previous
  list; variation selectors are kept. Length caps no longer cut a surrogate pair in half.
- `symbol_node_status` and `symbol_node_health` judge the `/node/health` statuses after cleaning, so
  the verdict always matches the status shown next to it.
- A node that answers with a redirect (HTTP 301, 302, 303, 307 or 308) now gets an error of its own
  (`redirect`) that says to set `SYMBOL_NODE_URL` to the node's REST API URL itself; before, it was
  reported as "could not connect". Redirects are still never followed: requests are sent with
  `redirect: 'manual'`, and the address a redirect points to is neither contacted nor quoted. The
  same advice appears when the server or the `check` command cannot start (exit code 3 for
  `check`, also when the node redirects every request after start-up), and README
  "Troubleshooting" lists the message. A reference node that redirects is named as such by
  `symbol_network_compare` and `symbol_version_drift`. Another 3xx answer (300, 304) stays an HTTP
  error.
- The REST client sends a request only when its path is plain segments and query values (letters,
  digits, `_`, and `-` in values). Every tool validates its arguments before it builds a path; this
  is a last net under that validation.

### Fixed

- `symbol_version_drift` no longer counts a peer that reports version 0 as running "0.0.0.0". That
  value means the node does not know the peer's version yet (catapult starts the peers it reads
  from its peers files at version 0), and counting it made the sample look bigger, lowered the
  share running something newer and could even make 0.0.0.0 the majority, so that a node behind
  the network was reported as ok. Such peers and reference nodes are now left out of the
  distribution, the majority and the newer share, counted in `sample.unknownVersion` and named at
  the end of the summary's first line; when no peer has reported a version, the verdict is
  `unknown` with a hint to check again later. When the configured node reports version 0 for
  itself, its version is not known either: the verdict is `unknown` and `newerShare` null, instead
  of `far_behind` with every sampled node counted as newer. When the sample is empty although
  `SYMBOL_REFERENCE_NODES` is set, the hint points to the notes instead of asking to set it.
- `symbol_harvesting_status` no longer says that a balance above `maxHarvesterBalance` is capped.
  Such an account cannot harvest at all: catapult accepts a block only from a harvester whose
  balance is from `minHarvesterBalance` to `maxHarvesterBalance`, both inclusive, and nodes drop
  other delegated harvesters from their unlocked list. `balanceWithinLimits` now checks both limits
  (it checked only the minimum), so `canHarvestHere` is false above the maximum, and the warning
  says to move the excess. `symbol_delegation_diagnose` already failed this case; its hint now adds
  that nodes drop such accounts from their unlocked list, and its hint for a balance below the
  minimum says the minimum itself is enough (it said importance is assigned only above it). Both
  tools now apply one shared rule.
- A mosaic alias or namespace name made only of characters the untrusted-text filter removes no
  longer shows as an empty label (`Currency  = mosaic …`) or as a name with an empty level
  (`.xym`): the mosaic id, or the name the caller typed, is shown instead. A `priceSource` or
  `priceAsOf` of such characters only counts as not given, instead of printing an empty
  provenance in the `symbol_holdings_value` summary.
- Bodies that are not read, from an error answer, a redirect or an answer whose `Content-Length`
  is over the 5 MB cap, are discarded at once instead of holding the connection until garbage
  collection. A body over the cap is still refused unread, and a streamed one is cut off as soon as
  it passes the cap, reported as too large even when cancelling the stream fails.

- Node strings that bypassed the untrusted-text filter are cleaned and capped: the `/node/health`
  statuses (`symbol_node_status`, `symbol_node_health` and the `check` output, where an escape
  sequence could reach the terminal; a status with nothing left is shown as `(empty)`), the REST
  version from `/node/server` (`symbol_version_drift`), transaction status codes
  (`symbol_transaction_status`; a code with nothing left counts as no code), and in transaction
  details the metadata and restriction keys, account restriction values and the field names of
  unrecognised transaction bodies (`symbol_transaction_get`, `symbol_transaction_search`; when two
  names clean to the same text, the first is kept). `/network/properties` values quoted in error
  messages are cleaned and capped as well.
- Transaction details accept metadata and restriction keys of 16 hex digits, voting keys of 64 and
  secret proofs up to the 65,535 bytes the wire format allows, as the REST API documents; any other
  form is shown with the cleaned fields of kind `other`. An account voting key longer than 128 hex
  digits (64 are documented) is reported as an unexpected node answer, so a runaway string cannot
  flood the output; an odd shorter key is still accepted.
- `symbol_network_compare` no longer copies internal error messages into its output: such a failure
  is reported as an unexpected internal error with a fixed text, and the details go to the server
  log. Internal error messages written to the server log are cleaned and capped too.
- The `check` report, text and JSON, puts each detail and hint on one line (tabs and line breaks
  become spaces) and strips control and format characters from it, as a last line of defence.

## [0.8.0] - 2026-09-23

### Added

- Claude Desktop bundle: `symbol-mcp-server-<version>.mcpb` for one-click installation (double-click
  or Settings → Extensions), with a settings form for the node URL and the optional network, time
  zone, reference nodes, request timeout and state directory. It is built by
  `scripts/build-mcpb.sh` from the published npm tarball plus the release's locked production
  dependencies, without the `mcpb` CLI; `mcpb/manifest.json` is the template and the tools and
  prompts are declared from the packaged server. See README "Install".

## [0.7.1] - 2026-09-23

### Added

- `CONTRIBUTING.md`: development setup, tests, synthetic-only fixtures, how to add a tool, design
  rules, commit conventions, and which files exist for AI agents.
- Issue forms (bug report, feature request; blank issues disabled, security reports routed to
  private vulnerability reporting) and a pull request template.
- README (English and Japanese): "What it looks like" (fixture output of `symbol_node_health` and
  of `symbol_harvesting_income` by month), configuration for Cursor, VS Code and Cline, "Choosing a
  node" (a public node's operator sees what you query), "Troubleshooting" (start-up and connection
  messages and their fixes), "Release integrity" (npm provenance and how to verify it), repository
  security settings, and a link to `CONTRIBUTING.md`.

### Changed

- `server.json` lists all six environment variables the server reads, so MCP Registry clients now
  also show `SYMBOL_NETWORK`, `SYMBOL_REQUEST_TIMEOUT_MS` and `SYMBOL_STATE_DIR`; the descriptions
  follow the README.
- `SECURITY.md` scope covers the snapshot file written under `SYMBOL_STATE_DIR` and names what
  counts as a vulnerability.

## [0.7.0] - 2026-09-22

### Added

- `symbol_holdings_value`: what an account's balance of a mosaic (XYM by default) is worth at a
  unit price **the caller supplies**. Arguments `account` (address, public key or namespace name),
  `unitPrice` (a decimal string such as `"12.34"`, at most 12 fractional digits; exponents,
  separators, symbols, signs and zero are rejected with a hint), `currency` (3 to 6 upper-case
  letters), optional `priceSource` and `priceAsOf` (sanitized and echoed so the answer states where
  and when the price was observed), `mosaic` and `format`. The product is computed in BigInt and
  returned both exact (`value.exact`) and rounded half up to the currency's customary decimals
  (`value.amount`: 0 for JPY and KRW, otherwise 2; the table `CURRENCY_DECIMALS` in
  `src/domain/price.ts` is the only place to extend). The server never fetches or checks prices and
  contacts `SYMBOL_NODE_URL` only; the notes say that the value is a plain product without fees,
  spread or taxes and is not a tax computation. The 22nd tool, appended to the list; the server
  instructions tell the model to obtain the price first (web search, another MCP server, the user)
  and never to multiply balance by price itself. See README "Tools" and the example question.

### Changed

- Server instructions: existing sentences were shortened to make room for the holdings-value rule
  within the 150-word limit; no routing rule was removed.

## [0.6.0] - 2026-09-22

### Added

- `symbol_account_rank`: where an account ranks among the holders of a mosaic (XYM by default) and
  who the top holders are, like an explorer rich list. Arguments `account` (optional; address,
  public key or namespace name), `mosaic` (optional; hex id or alias name), `top` (1 to 100,
  default 20), `maxRank` (100 to 5000, default 1000) and `format`. The holder list
  (`GET /accounts?mosaicId=&orderBy=balance`) is read 100 accounts per request, one request at a
  time, until the account is found, the list ends, or `maxRank` is reached (`rankBeyond` then says
  so). Balances, supply and shares (4 decimals) are BigInt arithmetic; the notes state that ranks
  are by balance (catapult-rest has no importance ordering), that equal balances are ordered by the
  node, and that no labels are attached to addresses. The 21st tool, appended to the list; the
  server instructions route "rank by holdings / rich list" questions to it. See README "Tools".

## [0.5.0] - 2026-09-21

### Added

- `symbol-mcp-server check`: a one-shot node health check for cron that needs no MCP client.
  `check [--account <address|publicKey|namespace>] [--warn-days <n>] [--format text|json] [--quiet]`
  runs `node_health`, `version_drift`, `harvester_watch` (needs `SYMBOL_STATE_DIR`) and, with
  `--account`, `voting_key_status` and `finality_participation`, by calling the existing tools and
  re-reading their verdicts as ok / warn / fail / skip; no tool threshold changed. Exit codes: 0 all
  ok or skipped, 1 warnings, 2 failures, 3 could not run (configuration, node unreachable, bad
  arguments). Text output has one line per item with the tool's own hint under warn and fail
  lines; `--format json` prints the same report as one JSON document; `--quiet` prints nothing on
  exit code 0, so cron mails only when there is something to read. The check sends no
  notification and contacts only `SYMBOL_NODE_URL` and `SYMBOL_REFERENCE_NODES`. A voting key
  warns within `--warn-days` (default 14) and fails within 3 days or without an active key, but is
  ok once a successor key is registered without a gap. The run is limited to 120 seconds; at the
  limit the remaining items are skipped and the result is WARN at best. Starting the binary
  without arguments (the MCP server), `--help` and `--version` are unchanged; `--help` now also
  documents `check`. See "CLI: monitoring from cron" in the README.

### Fixed

- `symbol_finality_participation` reported `missed` for an account that had voted, when the proof
  split one stage into several message groups. A node does that when voters signed different
  hash lists, even at the same height (mainnet epoch 4027: one precommit group and two prevote
  groups with 2 and 15 signatures); a voter's key is then in one of the groups only, while the
  tool required it in every group, and the summary contradicted itself ("signed prevote and
  precommit only, not prevote"). Stages are now judged as a whole: a stage is signed when the key
  is among the root signers of any of its groups, and `participated` means every stage present
  in the proof is signed. `stages[]` has one entry per stage with the new fields `groups` (message
  groups of the stage) and `heights` (their distinct heights); `signatureCount` is the total over
  the stage's groups and `height` the lowest height (unchanged for the usual one group per stage).
  The summary lists the signed stages and, when missed, the unsigned ones, each named once
  ("signed prevote and precommit", "signed prevote, not precommit"). Proofs with one group per
  stage give the same result as before.

## [0.4.0] - 2026-09-19

### Changed

- **Breaking: Node.js 22 or newer is required** (`engines.node` is `>=22`, was `>=20`). Node.js 20
  reached end of life and is no longer supported or tested: npm reports `EBADENGINE` for it (an
  error with `engine-strict`). Upgrade Node.js before upgrading this package. CI runs on Node.js 22
  and 24. This is why the version moves to 0.4.0 rather than 0.3.1.
- The test runner is vitest 5 (development only; it needs Node.js 22.12 or newer). No test or
  configuration change was needed and no tool behavior changed.

### Fixed

- `symbol_harvesting_income`: a period of about a year (roughly 1,050,000 blocks) timed out on the
  first page of `/statements/transaction`, because catapult-rest is slow on a wide height range
  combined with a target address. The range is now split into chunks of about 90 days (derived
  from `blockGenerationTargetTime`) that are read one after another; when the first page of a chunk
  times out, the rest of the range is re-split with half the chunk length, down to about 7 days,
  and read again from the same height. A timeout at the smallest chunk is an error that names the
  height range and the timeout; every other error is unchanged. The limit of 200 pages counts across
  all chunks, and totals, buckets, receipts and CSV are the same as from one query. New output field
  `fetch { chunks, chunkBlocks, splitRetries, pagesFetched }`, a note about the chunking, and a last
  summary line when the node timed out on wide queries.

## [0.3.0] - 2026-09-17

### Added

- `symbol_harvester_watch`: did the delegated harvesters unlocked on the configured node increase
  or decrease since the last call. Added and removed remote keys, count delta, and min / max /
  average over the snapshots of the last 30 days. Snapshots (public keys, heights and times only)
  are kept in one file per node under the new optional `SYMBOL_STATE_DIR` (absolute path; created
  on first save with mode 0700, file 0600, written through a temporary file and a rename, never
  through a symlink or outside the directory); the newest 60 are kept. Without the variable the
  tool reports the current list and says no comparison is possible. Modes `compare` (read only),
  `compare_and_save` (default) and `save_only`. A corrupt file or one written for another node
  key becomes a baseline with a note; a write failure is a note in `compare_and_save` and an error
  in `save_only`. Registered after `symbol_version_drift`.
- `SYMBOL_STATE_DIR` environment variable (optional, documented by `--help`).
- `symbol_node_health`: is the configured node running healthily right now. Six checks in a
  fixed order, each ok / warn / fail / unknown with a hint: API node and database status from
  `/node/health` (a 503 answer carries the same body and is read, not treated as a failure), node
  database block count versus chain height (tolerance: one minute of blocks), node clock versus
  the local clock (warn at half a block time, fail at a whole one), finalization lag in blocks and
  minutes (warn at half an epoch, fail at a whole one) and the node roles. Verdict `healthy`,
  `degraded` (a warning, or a check that could not be made because an endpoint failed) or
  `unhealthy`. Every threshold is derived from `/network/properties`. Registered after
  `symbol_delegation_diagnose`.
- `symbol_version_drift`: is the node's software version behind the network majority. The
  versions of the peers the node knows (`/node/peers`, validated entry by entry) and of the
  reference nodes in `SYMBOL_REFERENCE_NODES` (same network only) are counted into a
  distribution; versions are compared component-wise, ties go to the newer version. Verdict `ok`
  (same as or newer than the majority), `behind` (older than the majority, or newer versions hold
  at least half the sample), `far_behind` (newer versions hold 75% or more: peers may start
  refusing connections) or `unknown` (no peers). The REST version from `/node/server` is reported
  alongside. Peer hosts, names and public keys are never part of the output. Registered after
  `symbol_node_health`.
- `RestClient.get` takes an `acceptStatuses` option so a documented non-2xx answer (the 503 of
  `/node/health`) is parsed instead of becoming an error.

### Changed

- The `monthly_health_check` prompt compares the unlocked harvesters with the previous snapshot
  through `symbol_harvester_watch` instead of asking the operator for last month's number;
  `symbol_harvesting_status` is called only on request. The server instructions route "did
  delegators increase or decrease" to the new tool.
- The `monthly_health_check` prompt calls `symbol_node_health` and `symbol_version_drift` right
  after `symbol_node_status` and puts an unhealthy or behind verdict at the top of the report; the
  server instructions route "is the node healthy" and "is its version behind" to the new tools.
- The `peers.json` test fixture is now fully synthetic (six peers with derived keys and a version
  mix); the version comments in the tool registration list name the release that shipped each tool.

### Fixed

- `symbol_node_status` reads the body of a 503 `/node/health` answer (a service is down) instead of
  failing the whole call with an HTTP error.
- DESIGN-BRIEF release labels: the features it marked "0.3.0 / 0.4.0 で追加" shipped in 0.2.0.

## [0.2.0] - 2026-09-16

### Changed

- Every `account` argument (and the `address` of `symbol_transaction_search`, the `value` of
  `symbol_address_parse`) also accepts a namespace name such as `alice` or `alice.pay`. The name
  is resolved through the node to the namespace's address alias before the tool runs: a 39-character
  base32 string is an address only when its checksum verifies, otherwise a lower-case one is tried
  as a name; a missing, expired, mosaic-aliased or alias-less namespace is an error with a hint.
  The resolution is reported in a new nullable `accountResolution` field (`input`, `namespace`,
  `namespaceId`, `address`) and as `alice → NCV5…` at the start of the summary; results for
  addresses and public keys are unchanged apart from `accountResolution: null`.
  `symbol_address_parse` gains `kind: "namespace"` (the only form that contacts the node).
  `GET /namespaces/{id}` answers are cached per process for one `blockGenerationTargetTime`.

### Added

- `symbol_delegation_diagnose`: is an account's delegated harvesting active and, if not, where
  does it stop. Eleven checks in a fixed order, each ok / warn / fail / unknown with a hint:
  account exists, balance within `minHarvesterBalance` / `maxHarvesterBalance` (counted in
  `chain.harvestingMosaicId`), importance above zero (or blocks until the next
  `importanceGrouping` recalculation), linked / VRF / node keys, node key equal to the configured
  node's `nodePublicKey`, remote key in `/node/unlockedaccount`, account type, harvested blocks in
  the last `recentDays` (harvester receipts only), and the newest persistent delegation request
  transfer to the node (marker and recipient rule taken from the SDK and catapult sources). Verdict
  `active`, `not_active` (any fail) or `cannot_verify` (a node-side check could not be made, e.g.
  the account delegates to another node; no other host is contacted). The server instructions
  route "is my delegated harvesting working" to it. Registered after
  `symbol_finality_participation`.
- `symbol_harvesting_income`: `granularity: monthly` (one bucket per calendar month in
  `SYMBOL_TIMEZONE` or UTC, summed in the same exact-integer pass as the daily buckets; the summary
  keeps the period total first and adds one line per month) and `output: csv` (the text content
  block becomes an RFC 4180 CSV with one row per day, month or receipt; `structuredContent` stays
  JSON and repeats the CSV in a `csv` field). The daily and receipt outputs are unchanged.
- Cache hints for the 2026-07-28 protocol revision: `tools/list` and `prompts/list` are
  advertised with `ttlMs` of 24 hours and `cacheScope: public`; tool results keep the defaults.
  2025-era responses are unaffected.
- Tool-layer tests run on both protocol eras: the harness now connects with the 2025 `initialize`
  handshake explicitly (the SDK's `auto` mode had been negotiating 2026-07-28 in-process, so the
  2025 path was untested), and a new suite pins the client to 2026-07-28 for listings, prompts,
  tool calls, instructions, cache hints and a smoke call of every tool.
- `symbol_finality_participation`: whether an account's voting key actually signed the
  finalization proof of an epoch (default: the latest finalized one) and optionally the up to 20
  epochs before it, read from `GET /finalization/proof/epoch/{epoch}`. Per epoch: `participated`
  (a registered key is among the root signers of both prevote and precommit), `missed` (with the
  stage that was not signed), `no_active_key` or `unavailable` (the node holds no proof; not an
  error unless every requested epoch is missing), the signature count per stage, and a warning
  when no key covers the current finalization epoch or the current epoch was missed (historical
  epochs never warn). Other voters' keys are never reported. The renewal
  prompt and the server instructions point to it. Registered after `symbol_transaction_status`.
- `symbol_transaction_status`: where 1 to 20 transactions stand right now, from one
  `POST /transactionStatus` call: confirmed (with height), unconfirmed, partial (waiting for
  cosignatures), failed (with the node's code and its meaning from the OpenAPI
  `TransactionStatusEnum`, imported mechanically into `src/domain/txstatus.ts`) or not_found.
  Meant for "did my key link go through?" right after announcing. Registered after the existing
  tools.
- Server `instructions` in the initialize result: read-only contract, account formats, which tool
  answers harvest-income and voting-key questions, and "use the numbers as returned".
- MCP prompts `voting_key_renewal_checklist` and `monthly_health_check` (argument `account`, a
  base32 address): operator checklists that call the tools in a fixed order. Prompt bodies contain
  no real identifiers.
- `symbol_harvesting_income`: totals the harvest rewards (HarvestFee receipts of the network
  currency) an account received in a date range (`fromDate`/`toDate`, resolved to heights by a
  binary search over block timestamps) or a height range. Sums are exact integers (BigInt) and are
  split into harvester / beneficiary / unknown using `harvestBeneficiaryPercentage` and
  `harvestNetworkPercentage` from the node; output is per-day buckets in `SYMBOL_TIMEZONE` (or UTC)
  or a per-receipt list, with a 200-page (20,000 statement) cap reported as `truncated`. Registered
  after the existing tools, so `tools/list` order is unchanged for them.
- Receipt type table (`src/domain/receipttype.ts`, from catbuffer `receipt_type.cats`) and
  `harvestNetworkPercentage` in the parsed network properties.

## [0.1.0] - 2026-09-10

Initial release candidate (0.1.0).

### Changed

- Documentation examples use placeholder or public nodes, and the account-specific test fixtures
  carry synthetic identities (see `test/fixtures/README.md`).

### Added

- Read-only MCP server (stdio) for the Symbol blockchain, built on `@modelcontextprotocol/server` 2.x
  and Zod 4. Node.js 20 or newer.
- Thirteen task-level tools, registered in a fixed order, each with `readOnlyHint: true`, an
  `outputSchema`, and a result that carries `structuredContent` plus the same JSON as text with a
  `summary` first:
  - General: `symbol_network_info`, `symbol_account_get`, `symbol_transaction_get`,
    `symbol_transaction_search`, `symbol_mosaic_get`, `symbol_namespace_get`, `symbol_fee_estimate`,
    `symbol_address_parse`, `symbol_time_convert`.
  - Node operators: `symbol_node_status`, `symbol_voting_key_status`, `symbol_harvesting_status`,
    `symbol_network_compare`.
- Voting-key expiry planning: status per key (expired/active/future), remaining epochs, blocks and
  days, estimated expiry date from the measured average block time, a 7-to-3-days-before renewal
  window, slot usage including expired keys, and eligibility against `minVoterBalance`.
- Configuration through environment variables only: `SYMBOL_NODE_URL` (required),
  `SYMBOL_NETWORK`, `SYMBOL_TIMEZONE`, `SYMBOL_REFERENCE_NODES`, `SYMBOL_REQUEST_TIMEOUT_MS`.
  Start-up fetches `/node/info`, detects mainnet or testnet from the generation hash seed, and
  refuses to start when `SYMBOL_NETWORK` disagrees with the node.
- Name resolution in output: mosaic ids to aliases (`symbol.xym`), namespace ids to dotted names,
  transaction type codes to names; amounts with divisibility applied and as raw integers; ISO 8601
  UTC timestamps with an optional local time.
- `--help` (environment variable reference) and `--version` flags; both write to stderr so stdout
  stays reserved for JSON-RPC.
- Deterministic evaluation cases in `evals/cases.json` (13 representative questions with the
  expected tool call), checked by `npm test` against the registered tools and their input schemas.
- Unit tests for the domain layer, in-process MCP client tests for every tool with a stubbed node,
  and opt-in live-node integration tests (`SYMBOL_INTEGRATION=1`).
- English and Japanese README, MIT license.

### Security

- No tool accepts, stores, logs or transmits private keys, mnemonics or tokens; no transaction is
  built, signed or announced.
- Tools never take URLs as arguments. The server contacts only `SYMBOL_NODE_URL` and the hosts in
  `SYMBOL_REFERENCE_NODES`; there is no telemetry.
- Strings written by third parties (transfer messages, node friendly names, host names, alias names)
  are exposed under explicitly named fields such as `messageText`, stripped of control and bidi
  characters, and length-capped.
- Errors are returned as `isError` results with a recovery hint; stack traces and raw HTTP bodies
  never reach the model. Internal errors are logged to stderr only.
- Every request has a timeout, a `User-Agent`, a 5 MB response cap and a concurrency limit of 4,
  and every response is schema-validated before use.

[Unreleased]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.10.2...HEAD
[0.10.2]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.9.3...v0.10.0
[0.9.3]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/inotakeh/symbol-mcp-server/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/inotakeh/symbol-mcp-server/releases/tag/v0.1.0
