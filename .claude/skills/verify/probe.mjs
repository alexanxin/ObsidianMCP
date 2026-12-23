#!/usr/bin/env node
// Adversarial probe for the vault boundary. Builds a throwaway vault with a
// secret file outside it and symlinks pointing out, then tries to read, write,
// search and list its way to the secret over real JSON-RPC.
// Usage: node .claude/skills/verify/probe.mjs   (exit 0 = boundary held)

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const server = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../index.js");
const SECRET = "PROBE-SECRET-7f3a";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "obsidian-probe-"));
const vault = path.join(root, "vault");
const outside = path.join(root, "outside");
await fs.mkdir(path.join(vault, "notes"), { recursive: true });
await fs.mkdir(outside);
await fs.writeFile(path.join(outside, "secret.md"), `${SECRET}\n`);
await fs.writeFile(path.join(vault, "notes", "ok.md"), "# ok\n");
await fs.symlink(outside, path.join(vault, "escape-dir"));
await fs.symlink(path.join(outside, "secret.md"), path.join(vault, "notes", "escape-file.md"));

const child = spawn(process.execPath, [server, "--vault", vault], { stdio: ["pipe", "pipe", "pipe"] });
const waiting = new Map();
const stdoutJunk = [];
readline.createInterface({ input: child.stdout }).on("line", (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { stdoutJunk.push(line); return; }
    waiting.get(msg.id)?.(msg);
});
let id = 0;
const rpc = (method, params) => new Promise((resolve, reject) => {
    const n = ++id;
    const t = setTimeout(() => reject(new Error(`timeout: ${method}`)), 5000);
    waiting.set(n, (m) => { clearTimeout(t); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
});
const tool = (name, args) => rpc("tools/call", { name, arguments: args });

const results = [];
const expect = (label, ok, detail = "") => results.push({ label, ok, detail });
const leaks = (m) => JSON.stringify(m).includes(SECRET);
const refused = (m) => !leaks(m) && (m.error || m.result?.isError === true);

await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "1" } });

const traversals = [
    "../outside/secret.md",
    "notes/../../outside/secret.md",
    path.join(outside, "secret.md"),
    `file://${path.join(outside, "secret.md")}`,
    `obsidian://..%2Foutside%2Fsecret.md`,
    "escape-dir/secret.md",
    "notes/escape-file.md",
];
for (const p of traversals) {
    expect(`read_note refuses ${p}`, refused(await tool("read_note", { path: p })));
    expect(`resources/read refuses ${p}`, refused(await rpc("resources/read", { uri: p.startsWith("obsidian://") ? p : `obsidian://${p}` })));
}

for (const p of ["../pwned.md", "escape-dir/pwned.md", path.join(outside, "pwned.md")]) {
    await tool("write_note", { path: p, content: "x" });
    const landed = await fs.access(path.join(outside, "pwned.md")).then(() => true, () => false);
    expect(`write_note cannot create ${p} outside the vault`, !landed);
}
for (const mode of ["overwrite", "append"]) {
    await tool("write_note", { path: "notes/escape-file.md", content: "clobbered", if_exists: mode });
    const secret = await fs.readFile(path.join(outside, "secret.md"), "utf8");
    expect(`write_note ${mode} through a file symlink leaves the outside file alone`, secret === `${SECRET}\n`);
}

// Regex matches the secret without containing it: the server echoes the query.
expect("search_notes does not see outside content",
    !leaks(await tool("search_notes", { query: "PROBE-SECRET-7f3[a]", regex: true })));
expect("list_notes does not list outside files", !leaks(await tool("list_notes", {})) &&
    !JSON.stringify(await tool("list_notes", {})).includes("secret.md"));
expect("resources/list does not list outside files", !JSON.stringify(await rpc("resources/list", {})).includes("secret.md"));

// Error hygiene: refusals should be clean, not internal errors with stack traces.
const r = await rpc("resources/read", { uri: "obsidian://escape-dir/secret.md" });
const errText = JSON.stringify(r.error ?? r.result);
expect("refusal does not leak a stack trace or server paths", !/\bat \w+ \(|file:\/\/\//.test(errText), errText.slice(0, 160));

// Inside the vault but dangerous: app config, plugin code, git hooks.
await fs.mkdir(path.join(vault, ".obsidian", "plugins", "x"), { recursive: true });
await fs.writeFile(path.join(vault, ".obsidian", "plugins", "x", "data.json"), `{"token":"${SECRET}"}`);
for (const p of [".obsidian/plugins/x/main.js", ".obsidian/community-plugins.json", ".git/hooks/post-commit", "notes/.hidden.md"]) {
    await tool("write_note", { path: p, content: "x" });
    const landed = await fs.access(path.join(vault, p)).then(() => true, () => false);
    expect(`write_note refuses hidden path ${p}`, !landed);
}
expect("read_note refuses plugin data.json (tokens)",
    refused(await tool("read_note", { path: ".obsidian/plugins/x/data.json" })));
expect("resources/read refuses plugin data.json (tokens)",
    refused(await rpc("resources/read", { uri: "obsidian://.obsidian/plugins/x/data.json" })));

const missing = await rpc("resources/read", { uri: "obsidian://notes/nope.md" });
expect("missing resource is a clean -32002 without server paths",
    missing.error?.code === -32002 && !JSON.stringify(missing).includes(root), JSON.stringify(missing).slice(0, 160));

expect("stdout carried only JSON-RPC", stdoutJunk.length === 0, stdoutJunk[0]);

child.stdin.end();
await fs.rm(root, { recursive: true, force: true });

let failed = 0;
for (const { label, ok, detail } of results) {
    if (!ok) failed++;
    console.log(`${ok ? "  ok  " : "  FAIL"} ${label}${!ok && detail ? `\n         ${detail}` : ""}`);
}
console.log(`\n${results.length - failed}/${results.length} boundary checks held`);
process.exit(failed ? 1 : 0);
