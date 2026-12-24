---
name: verify
description: Verify a change to the Obsidian MCP server end to end before calling it done — run the protocol tests, attack the vault boundary, and exercise the changed behaviour live over JSON-RPC. Use after any edit to index.js or test/, and before any commit, PR or "it works" claim.
---

# Verify

Passing `npm test` is necessary, not sufficient. This server's whole promise is
"nothing is read or written outside the vault," and the smoke test does not try
to break that. Do all four steps; report each as passed, failed (with output),
or skipped (with the reason).

## 1. Protocol tests

```bash
npm test          # expect: N/N checks passed
```

## 2. Attack the boundary

```bash
node .claude/skills/verify/probe.mjs     # exit 0 = boundary held
```

It builds a throwaway vault with a secret file outside it and symlinks pointing
out, then tries traversal (`../`, absolute paths, `file://`, encoded
`obsidian://`), symlinked dirs and files, writes in every `if_exists` mode,
search, listing and resources. It also checks that refusals are clean errors,
without stack traces or server paths.

If the change adds a new way to name a path (new tool, new URI scheme, new
argument), add those cases to `probe.mjs` before trusting the result.

## 3. Exercise the change live

The tests check what someone thought of earlier. Check what you just changed:
start the server on a temp vault and send the exact JSON-RPC a client would.

```bash
V=$(mktemp -d); mkdir -p "$V/notes"; echo "# hi #tag" > "$V/notes/a.md"
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"v","version":"1"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"<tool>","arguments":{}}}' \
  | node index.js --vault "$V"
```

Read the actual responses. Look at the edge cases too: empty vault, missing
argument, unicode and spaces in names, a large note.

### 3b. Through a real client

Hand-written JSON-RPC only proves the protocol as we understand it. The
official MCP Inspector CLI uses the official SDK, so it catches what we
misread in the spec (it is also how we know version negotiation works with
newer clients):

```bash
npx -y @modelcontextprotocol/inspector --cli node index.js --vault "$V" --method tools/list
npx -y @modelcontextprotocol/inspector --cli node index.js --vault "$V" \
  --method tools/call --tool-name search_notes --tool-arg query=hi
npx -y @modelcontextprotocol/inspector --cli node index.js --vault "$V" \
  --method resources/read --uri "obsidian://notes/a.md"
```

It is a dev-time check, fetched by npx; it never becomes a dependency.

Before changing anything protocol-level (versions, error codes, new
methods), read the spec for the exact revision first. Context7 serves each
revision (e.g. `/websites/modelcontextprotocol_io_specification_2025-06-18`).
The rules for this project are in `docs/SECURITY.md` and `docs/DESIGN.md`.

## 4. Close the loop

- A bug found in step 2 or 3 gets a regression check in `test/smoke.mjs`
  (behaviour) or `probe.mjs` (boundary), then a fix, then all steps again.
- stdout must carry only JSON-RPC frames; logs go to stderr.
- Zero runtime dependencies is a feature: do not add any to make a check easier.
