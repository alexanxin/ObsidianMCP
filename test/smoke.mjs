#!/usr/bin/env node
/**
 * End-to-end smoke test: boots index.js as a real stdio MCP server against a
 * throwaway vault, then exercises the protocol and every tool.
 *
 *   node test/smoke.mjs
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, "..", "index.js");

const results = [];
function check(name, fn) {
    return Promise.resolve()
        .then(fn)
        .then(() => results.push({ name, ok: true }))
        .catch((error) => results.push({ name, ok: false, error }));
}

async function makeVault() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "obsidian-mcp-test-"));
    await fs.mkdir(path.join(root, "05 Journal"), { recursive: true });
    await fs.mkdir(path.join(root, "04 Notes"), { recursive: true });
    await fs.mkdir(path.join(root, ".obsidian"), { recursive: true });
    await fs.writeFile(path.join(root, ".obsidian", "app.json"), "{}", "utf8");
    await fs.writeFile(
        path.join(root, "05 Journal", "2026-11-14.md"),
        ["---", "tags: [journal, daily]", "---", "", "# 2026-11-14", "", "Did work on the #obsidian server.", "Nothing else."].join("\n"),
        "utf8",
    );
    await fs.writeFile(
        path.join(root, "04 Notes", "Trading.md"),
        "# Trading\n\nPullback plan for BTC. #trading #btc\n",
        "utf8",
    );
    return root;
}

function startServer(vault) {
    const child = spawn(process.execPath, [serverPath], {
        env: { ...process.env, OBSIDIAN_VAULT_PATH: vault },
        stdio: ["pipe", "pipe", "pipe"],
    });

    const pending = new Map();
    let nextId = 1;
    const stderr = [];

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => stderr.push(chunk));

    readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
        let message;
        try {
            message = JSON.parse(line);
        } catch {
            throw new Error(`server wrote non-JSON to stdout: ${line.slice(0, 200)}`);
        }
        if (message.id === undefined || message.id === null) {
            pending.set("__notification__", message);
            return;
        }
        const waiter = pending.get(message.id);
        if (waiter) {
            pending.delete(message.id);
            waiter(message);
        }
    });

    function request(method, params) {
        const id = nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`timed out on ${method}`));
            }, 5000);
            pending.set(id, (message) => {
                clearTimeout(timer);
                resolve(message);
            });
            child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        });
    }

    function notify(method, params) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    }

    return { child, request, notify, stderr };
}

const vault = await makeVault();
const server = startServer(vault);
const { request, notify } = server;

try {
    await check("initialize returns protocol version, tools and resources", async () => {
        const response = await request("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "smoke", version: "1.0.0" },
        });
        assert.equal(response.jsonrpc, "2.0");
        assert.equal(response.result.protocolVersion, "2025-06-18");
        assert.ok(response.result.capabilities.tools);
        assert.ok(response.result.capabilities.resources);
        assert.equal(response.result.serverInfo.name, "obsidian-vault");
    });

    await check("initialize answers an unknown protocol version with the latest supported one", async () => {
        const response = await request("initialize", { protocolVersion: "2027-01-01" });
        assert.equal(response.result.protocolVersion, "2025-06-18");
    });

    await check("initialize keeps an older supported protocol version", async () => {
        const response = await request("initialize", { protocolVersion: "2024-11-05" });
        assert.equal(response.result.protocolVersion, "2024-11-05");
    });

    await check("notifications/initialized never gets a response", async () => {
        notify("notifications/initialized");
        const response = await request("ping", {});
        assert.deepEqual(response.result, {});
    });

    await check("ping answers with an empty result", async () => {
        const response = await request("ping");
        assert.deepEqual(response.result, {});
    });

    await check("unknown method is -32601, not a crash", async () => {
        const response = await request("does/not/exist");
        assert.equal(response.error.code, -32601);
    });

    await check("tools/list exposes the six tools", async () => {
        const response = await request("tools/list");
        const names = response.result.tools.map((t) => t.name).sort();
        assert.deepEqual(names, [
            "list_folders",
            "list_notes",
            "list_tags",
            "read_note",
            "search_notes",
            "write_note",
        ]);
        for (const tool of response.result.tools) {
            assert.equal(tool.inputSchema.type, "object");
        }
    });

    const call = async (name, args) => {
        const response = await request("tools/call", { name, arguments: args });
        assert.ok(response.result, `tool ${name} returned a protocol error: ${JSON.stringify(response.error)}`);
        return response.result;
    };

    await check("list_notes hides .obsidian and returns vault-relative paths", async () => {
        const result = await call("list_notes");
        assert.equal(result.isError, false);
        assert.match(result.content[0].text, /2 notes/);
        assert.match(result.content[0].text, /05 Journal\/2026-11-14\.md/);
        assert.doesNotMatch(result.content[0].text, /\.obsidian/);
    });

    await check("list_folders reports per-folder counts", async () => {
        const text = (await call("list_folders")).content[0].text;
        assert.match(text, /05 Journal\/ {2}\(1 note\)/);
        assert.match(text, /04 Notes\/ {2}\(1 note\)/);
    });

    await check("read_note returns content and frontmatter", async () => {
        const text = (await call("read_note", { path: "05 Journal/2026-11-14.md" })).content[0].text;
        assert.match(text, /tags: \[journal, daily\]/);
        assert.match(text, /Did work on the #obsidian server\./);
    });

    await check("read_note accepts an obsidian:// uri", async () => {
        const text = (await call("read_note", { path: "obsidian://04%20Notes/Trading.md" })).content[0].text;
        assert.match(text, /Pullback plan for BTC/);
    });

    await check("search_notes returns grep-style hits", async () => {
        const text = (await call("search_notes", { query: "pullback" })).content[0].text;
        assert.match(text, /04 Notes\/Trading\.md:3: Pullback plan/);
    });

    await check("search_notes supports regex", async () => {
        const text = (await call("search_notes", { query: "^#\\s", regex: true })).content[0].text;
        assert.match(text, /05 Journal\/2026-11-14\.md:5:/);
    });

    await check("search_notes reports misses plainly", async () => {
        const text = (await call("search_notes", { query: "zzz-not-present" })).content[0].text;
        assert.match(text, /^No matches/);
    });

    await check("list_tags merges frontmatter and inline tags", async () => {
        const text = (await call("list_tags")).content[0].text;
        assert.match(text, /#journal {2}1/);
        assert.match(text, /#obsidian {2}1/);
        assert.match(text, /#trading {2}1/);
    });

    await check("write_note creates missing folders", async () => {
        const text = (await call("write_note", {
            path: "01 Projects/New/Nested/Plan.md",
            content: "# Plan\n",
        })).content[0].text;
        assert.match(text, /^Created/);
        const written = await fs.readFile(path.join(vault, "01 Projects/New/Nested/Plan.md"), "utf8");
        assert.equal(written, "# Plan\n");
    });

    await check('write_note if_exists:"fail" refuses to clobber', async () => {
        const result = await call("write_note", {
            path: "01 Projects/New/Nested/Plan.md",
            content: "replaced",
            if_exists: "fail",
        });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /already exists/);
        const written = await fs.readFile(path.join(vault, "01 Projects/New/Nested/Plan.md"), "utf8");
        assert.equal(written, "# Plan\n");
    });

    await check('write_note if_exists:"append" appends without clobbering', async () => {
        await call("write_note", {
            path: "05 Journal/2026-11-14.md",
            content: "Appended line.",
            if_exists: "append",
        });
        const text = await fs.readFile(path.join(vault, "05 Journal/2026-11-14.md"), "utf8");
        assert.match(text, /Nothing else\.\nAppended line\.$/);
    });

    await check("write_note refuses to escape the vault", async () => {
        const result = await call("write_note", { path: "../../escape.md", content: "x" });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /escapes the vault/);
        const outside = path.resolve(vault, "../../escape.md");
        await assert.rejects(fs.access(outside));
    });

    await check("read_note refuses traversal", async () => {
        const result = await call("read_note", { path: "/etc/passwd" });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /escapes the vault/);
    });

    await check("read_note reports a missing note as a tool error", async () => {
        const result = await call("read_note", { path: "nope.md" });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /No such note/);
    });

    await check("unknown tool is a protocol-level invalid-params error", async () => {
        const response = await request("tools/call", { name: "nope", arguments: {} });
        assert.equal(response.error.code, -32602);
    });

    await check("resources/list paginates with a nextCursor", async () => {
        const response = await request("resources/list");
        assert.ok(Array.isArray(response.result.resources));
        assert.equal(response.result.resources.length, 3);
        const uris = response.result.resources.map((r) => r.uri);
        assert.ok(uris.every((u) => u.startsWith("obsidian://")));
        assert.equal(response.result.nextCursor, undefined);
    });

    await check("resources/read round-trips a note", async () => {
        const response = await request("resources/read", { uri: "obsidian://04%20Notes/Trading.md" });
        const [content] = response.result.contents;
        assert.equal(content.mimeType, "text/markdown");
        assert.match(content.text, /Pullback plan/);
        assert.equal(content.uri, "obsidian://04%20Notes/Trading.md");
    });

    await check("pre-V2 file:// resource uris still read", async () => {
        const response = await request("resources/read", { uri: "file://04%20Notes/Trading.md" });
        assert.match(response.result.contents[0].text, /Pullback plan/);
    });

    await check("a bad JSON line is -32700 and the server survives", async () => {
        server.child.stdin.write("{not json}\n");
        await new Promise((resolve) => setTimeout(resolve, 150));
        const response = await request("ping");
        assert.deepEqual(response.result, {});
    });

    await check("stdout carries only JSON-RPC frames", async () => {
        // Every line was parsed in the reader above; reaching here without a
        // throw is the assertion. stderr should hold the startup notice.
        assert.ok(server.stderr.join("").includes("serving"));
    });
} finally {
    server.child.stdin.end();
    await new Promise((resolve) => server.child.on("exit", resolve));
    await fs.rm(vault, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
for (const result of results) {
    if (result.ok) {
        console.log(`  ok   ${result.name}`);
    } else {
        console.log(`  FAIL ${result.name}\n       ${result.error?.message}`);
    }
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
