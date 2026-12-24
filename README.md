# Obsidian MCP Server

A [Model Context Protocol](https://modelcontextprotocol.io) server that gives an
AI assistant access to an Obsidian vault: it lists folders and notes, searches
note contents, reads notes, and writes or appends to them.

Zero runtime dependencies — it speaks newline-delimited JSON-RPC 2.0 over stdio
using only Node's standard library, so it starts in milliseconds and cannot be
broken by a failed `npm install`.

## Requirements

- Node.js 18 or newer
- An Obsidian vault (a folder of `.md` files)

## Configuration

| Setting | Meaning |
| --- | --- |
| `OBSIDIAN_VAULT_PATH` | Vault folder. Absolute, or starting with `~`. |
| `--vault <path>` | Same, as a flag; wins over the env var. |
| default | `~/Desktop/Claude/obsidian` |

Nothing is written outside the vault, and nothing is read from outside it: every
path is resolved and checked against the vault root, including through symlinks.
Hidden files and folders (`.obsidian`, `.git`, `.trash`) are off limits too:
they hold plugin code and tokens. See `docs/SECURITY.md` for the threat model.

```bash
node index.js --vault ~/Documents/Obsidian\ Main\ Vault
node index.js --version    # obsidian-vault 2.0.0
npm test                   # 26-check end-to-end protocol test
```

The server refuses to start, with a readable message on stderr, if the vault
path does not exist. That is deliberate: an empty tool result is worse than an
obvious error.

## Registering it

OpenCode (V2 schema, global config):

```bash
opencode mcp add obsidian --global \
  --env OBSIDIAN_VAULT_PATH=/Users/you/Desktop/Claude/obsidian \
  -- node /Users/you/Desktop/Raboten/ObsidianMCP/index.js
opencode mcp list
```

Claude Desktop, Gemini CLI, Qwen CLI, Kilo Code and most other clients use the
same shape:

```json
{
  "mcpServers": {
    "obsidian": {
      "command": "node",
      "args": ["/path/to/ObsidianMCP/index.js"],
      "env": { "OBSIDIAN_VAULT_PATH": "/path/to/your/vault" }
    }
  }
}
```

## Tools

| Tool | Purpose |
| --- | --- |
| `list_folders` | Every folder with a note count. Best first call on an unfamiliar vault. |
| `list_notes` | Vault-relative note paths, optionally limited to one `folder`. |
| `search_notes` | Grep-style hits (`path:line: text`), literal or `regex`, case-insensitive by default. |
| `list_tags` | Frontmatter and inline `#tags`, counted, most used first. |
| `read_note` | One note's full Markdown, frontmatter included. Accepts `obsidian://` URIs. |
| `write_note` | Create/overwrite/append a note; creates missing folders. |

`write_note` takes `if_exists: "overwrite" | "append" | "fail"`. Use `append`
for daily logs so two agents cannot clobber each other's entries.

Every note is also exposed as an MCP **resource** (`obsidian://<path>`), so
clients that support resources can browse the vault as a file tree.
`resources/list` is paginated at 200 entries, so a large vault does not arrive
in one message.

## Behaviour worth knowing

- `.obsidian/`, `.trash/`, `.git/` and `node_modules/` are never scanned; other
  dot-files and dot-folders are skipped too.
- Reads are capped at 4 MB per note.
- Searches scan at most 5,000 notes by default and stop at 60 hits; both limits
  are parameters.
- Bad JSON on stdin yields a `-32700` response; the server keeps running.
- Notifications never receive a reply, per the JSON-RPC spec.
- Unknown protocol versions are echoed back rather than rejected, so a newer
  client still connects.

## Layout

```
index.js          # the server (no dependencies)
test/smoke.mjs    # end-to-end test against a throwaway vault
package.json
```
