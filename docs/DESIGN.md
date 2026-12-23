# Design principles

The decisions that are not obvious from the code. When one of these and a
"cleaner" approach disagree, these win unless this file is changed first.

1. **Zero runtime dependencies.** Node standard library only, so the server
   starts in milliseconds and a failed `npm install` cannot break it.
   Dev-time tools fetched by `npx` (like the MCP Inspector) are fine.
2. **stdout is the protocol.** Only newline-delimited JSON-RPC frames go to
   stdout. Every log line goes to stderr. One stray `console.log` breaks
   every client.
3. **Fail loudly at start, gently at runtime.** A missing vault stops the
   server with a readable message: an empty result is worse than an obvious
   error. A bad request returns a clear error, and the server keeps running.
4. **Follow the spec revision we claim.** Version negotiation answers with
   a version we actually implement, never an echo. Error codes come from the
   spec (`-32002` resource not found, `-32602` invalid params, `-32603`
   internal). Check the exact revision before changing protocol behaviour.
5. **Tool errors versus protocol errors.** A problem the model can fix (bad
   path, missing note, refusal) is a tool result with `isError: true`, so the
   model sees it and tries again. A malformed request is a JSON-RPC error.
6. **Vault-relative paths in, vault-relative paths out.** The client never
   needs to know where the vault lives on disk.
7. **Text for the model.** Results are short, grep-style text that a model
   reads well, not nested JSON.
