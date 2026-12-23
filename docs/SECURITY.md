# Threat model

What this server protects, from whom, and which trade-offs are deliberate.
Change a decision here before changing the code that enforces it.

## What we protect

1. **The machine outside the vault.** Nothing outside the vault root is read,
   written, listed or searched. Symlinks are resolved and must stay inside.
2. **The machine through the vault.** Hidden paths (any segment starting with
   `.`) are off limits for read and write: `.obsidian/plugins/*` is code
   Obsidian runs, `.obsidian/plugins/*/data.json` often holds API tokens, and
   `.git/hooks` runs on commit. Writing there would turn a prompt injection
   into code execution on the user's machine.
3. **The server's internals.** Errors to the client carry no stack traces and
   no absolute server paths. Details go to stderr for the operator.

## Whom we trust

| Party | Trusted? | Why |
| --- | --- | --- |
| The person who runs the server | Yes | They chose the vault path. |
| The AI client | Partly | It acts for the user, but it reads note contents, and notes can carry prompt-injection text (web clips, synced or shared notes). Assume any tool call may be attacker-shaped. |
| Note contents | No | Data, never instructions. The server never executes or interprets them. |
| Symlinks inside the vault | Only if they stay inside | One that leaves the vault is refused, for reads and writes. |

## Deliberate trade-offs (not bugs)

- **Writes inside the vault are allowed, including overwrite.** That is the
  point of the server. `if_exists: "fail"` and `"append"` exist for clients
  that want to be careful; overwrite stays the default for compatibility.
- **Any file extension can be written** outside hidden folders. Obsidian does
  not execute `.md`, `.canvas` or attachments, so this is not a code path.
- **No auth on stdio.** Whoever can start the process already has the user's
  file permissions.

## Open decisions for the owner

- Should overwrite stop being the default (make it `"fail"`)? Safer against
  an injected "rewrite my journal", but breaks clients that rely on it.
- Should writes be limited to `.md` (and maybe `.canvas`)?

## How this is checked

`node .claude/skills/verify/probe.mjs` attacks every rule above. A new way to
name a path (tool, URI scheme, argument) needs new probe cases first.
