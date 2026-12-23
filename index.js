#!/usr/bin/env node
/**
 * obsidian-vault — a Model Context Protocol server for an Obsidian vault.
 *
 * Speaks newline-delimited JSON-RPC 2.0 over stdio, with no runtime dependencies
 * beyond Node's standard library, so it starts instantly and cannot be broken by
 * a failed npm install.
 *
 * Configuration:
 *   OBSIDIAN_VAULT_PATH   absolute path, or a path starting with "~"
 *                         (default: ~/Desktop/Claude/obsidian)
 *   --vault <path>        same, as a command-line flag (wins over the env var)
 *
 * All diagnostics go to stderr. stdout carries protocol traffic only.
 */
import { promises as fs, realpathSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";

const SERVER_NAME = "obsidian-vault";
const SERVER_VERSION = "2.0.0";
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const KNOWN_PROTOCOL_VERSIONS = new Set([
    "2024-11-05",
    "2025-03-26",
    "2025-06-18",
]);
const MAX_READ_BYTES = 4 * 1024 * 1024;
const RESOURCE_PAGE_SIZE = 200;

// Directories never scanned, whatever their name casing.
const IGNORED_DIRS = new Set([
    ".obsidian",
    ".trash",
    ".git",
    ".github",
    "node_modules",
    ".tmp.drivedownload",
    ".tmp.driveupload",
]);

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A problem with the client's request (bad params, unknown method). */
class ProtocolError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

/** A problem executing a tool; reported to the model, not as a JSON-RPC error. */
class ToolError extends Error {}

// ---------------------------------------------------------------------------
// Vault resolution
// ---------------------------------------------------------------------------

function expandHome(value) {
    if (value === "~") return os.homedir();
    if (value.startsWith("~/") || value.startsWith("~\\")) {
        return path.join(os.homedir(), value.slice(2));
    }
    return value;
}

function vaultFromArgs(argv) {
    const index = argv.findIndex((a) => a === "--vault" || a === "-v");
    if (index !== -1 && argv[index + 1]) return argv[index + 1];
    return process.env.OBSIDIAN_VAULT_PATH;
}

const configuredVault = vaultFromArgs(process.argv.slice(2));
const vaultRequest = configuredVault?.trim() || "~/Desktop/Claude/obsidian";
const vaultPath = path.resolve(expandHome(vaultRequest));

// VAULT is absolute and symlink-free: every containment check compares against
// it. A missing vault leaves it undefined and main() reports the problem, so the
// client sees a readable reason instead of a stack trace.
let VAULT;
let vaultError;
try {
    VAULT = realpathSync.native(vaultPath);
} catch (error) {
    vaultError = error;
}

function describeSetup() {
    return [
        "",
        "  Obsidian MCP server cannot start.",
        "",
        `  Vault path: ${vaultPath}`,
        `  Source:     ${configuredVault ? "OBSIDIAN_VAULT_PATH / --vault" : "default"}`,
        `  Problem:    ${vaultError?.code === "ENOENT" ? "no such directory" : vaultError?.message ?? "not a directory"}`,
        "",
        '  Set OBSIDIAN_VAULT_PATH, or pass --vault "<path>", to your vault folder.',
        "",
    ].join("\n");
}

// ---------------------------------------------------------------------------
// File system helpers
// ---------------------------------------------------------------------------

const isMarkdown = (name) => name.toLowerCase().endsWith(".md");
const toPosix = (p) => p.split(path.sep).join("/");

/** Every .md file in the vault, as vault-relative POSIX paths, sorted. */
async function listNoteFiles() {
    const found = [];
    const stack = [""];

    while (stack.length > 0) {
        const rel = stack.pop();
        const abs = rel ? path.join(VAULT, rel) : VAULT;
        let entries;
        try {
            entries = await fs.readdir(abs, { withFileTypes: true });
        } catch {
            continue; // unreadable directory: skip it, keep going
        }
        for (const entry of entries) {
            // Dot-prefixed names cover .obsidian, .trash, .git and friends.
            if (entry.name.startsWith(".")) continue;
            const childRel = rel ? `${rel}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                if (!IGNORED_DIRS.has(entry.name)) stack.push(childRel);
            } else if (entry.isFile() && isMarkdown(entry.name)) {
                found.push(childRel);
            }
        }
    }

    found.sort((a, b) => a.localeCompare(b));
    return found;
}

/**
 * Turn whatever the caller passed into a vault-relative path plus an absolute
 * path, refusing anything that resolves outside the vault.
 */
function resolveNotePath(input) {
    if (typeof input !== "string" || input.trim() === "") {
        throw new ToolError('"path" is required (vault-relative, e.g. "05 Journal/2026-11-14.md")');
    }

    let candidate = input.trim();
    if (candidate.startsWith("obsidian://")) {
        candidate = decodeURIComponent(candidate.slice("obsidian://".length));
    } else if (candidate.startsWith("file://")) {
        candidate = decodeURIComponent(candidate.slice("file://".length));
    }

    const absolute = path.isAbsolute(candidate)
        ? path.resolve(candidate)
        : path.resolve(VAULT, candidate);
    const relative = path.relative(VAULT, absolute);

    if (relative === "") {
        throw new ToolError(`"${input}" is the vault root, not a note`);
    }
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new ToolError(`Path escapes the vault: ${input}`);
    }
    // Dot-folders hold app config, plugin code and secrets (.obsidian/plugins,
    // .git/hooks, plugin data.json tokens). Writing there can run code on the
    // user's machine; reading can leak tokens. Listings already hide them.
    if (toPosix(relative).split("/").some((segment) => segment.startsWith("."))) {
        throw new ToolError(`Hidden files and folders are off limits: ${input}`);
    }

    return { absolute, relative: toPosix(relative) };
}

/**
 * Defeat symlinks: resolve the nearest existing ancestor of `absolute` and make
 * sure it is still inside the vault. A lexical check alone would let
 * `notes -> /etc` through.
 */
async function assertNoSymlinkEscape(absolute) {
    let probe = absolute;
    for (;;) {
        try {
            const real = await fs.realpath(probe);
            const relative = path.relative(VAULT, real);
            if (relative.startsWith("..") || path.isAbsolute(relative)) {
                throw new ToolError("Refusing to follow a symlink that leaves the vault");
            }
            return;
        } catch (error) {
            if (error instanceof ToolError) throw error;
            if (error.code !== "ENOENT") throw error;
            const parent = path.dirname(probe);
            if (parent === probe) return; // ran out of path to check
            probe = parent;
        }
    }
}

async function readNoteFile(absolute) {
    const stats = await fs.stat(absolute);
    if (!stats.isFile()) throw new ToolError("That path is a directory, not a note");
    if (stats.size > MAX_READ_BYTES) {
        throw new ToolError(
            `Note is ${(stats.size / 1024 / 1024).toFixed(1)} MB, above the ${MAX_READ_BYTES / 1024 / 1024} MB read limit`,
        );
    }
    return fs.readFile(absolute, "utf8");
}

async function writeNoteFile(absolute, content) {
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, content, "utf8");
}

// ---------------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------------

function formatList(notes) {
    return notes.join("\n");
}

async function toolListNotes({ folder, limit } = {}) {
    let notes = await listNoteFiles();

    if (typeof folder === "string" && folder.trim() !== "") {
        const prefix = toPosix(path.normalize(folder.trim())).replace(/^\.\/|\/+$/g, "");
        notes = notes.filter((n) => n === prefix || n.startsWith(`${prefix}/`));
    }

    const total = notes.length;
    const max = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 500;
    const shown = notes.slice(0, max);

    const lines = [`${total} note${total === 1 ? "" : "s"}${folder ? ` under "${folder}"` : " in the vault"}.`];
    if (shown.length < total) lines.push(`Showing the first ${shown.length}; raise "limit" or narrow with "folder".`);
    lines.push("", formatList(shown));
    return lines.join("\n");
}

async function toolListFolders() {
    const notes = await listNoteFiles();
    const counts = new Map();
    for (const note of notes) {
        const parts = note.split("/");
        parts.pop();
        let prefix = "";
        for (const part of parts) {
            prefix = prefix ? `${prefix}/${part}` : part;
            counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
        }
    }
    if (counts.size === 0) return "The vault has no sub-folders with notes.";

    const lines = [...counts.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([folder, count]) => `${folder}/  (${count} note${count === 1 ? "" : "s"})`);
    return lines.join("\n");
}

async function toolReadNote({ path: notePath }) {
    const { absolute, relative } = resolveNotePath(notePath);
    await assertNoSymlinkEscape(absolute);
    try {
        const content = await readNoteFile(absolute);
        return `# ${relative}\n\n${content}`;
    } catch (error) {
        if (error.code === "ENOENT") throw new ToolError(`No such note: ${relative}`);
        throw error;
    }
}

async function toolWriteNote({ path: notePath, content, if_exists } = {}) {
    if (typeof content !== "string") {
        throw new ToolError('"content" is required and must be a string');
    }
    const mode = if_exists ?? "overwrite";
    if (!["overwrite", "append", "fail"].includes(mode)) {
        throw new ToolError('"if_exists" must be "overwrite", "append" or "fail"');
    }

    const { absolute, relative } = resolveNotePath(notePath);
    await assertNoSymlinkEscape(absolute);

    const exists = await fs
        .stat(absolute)
        .then((s) => s.isFile())
        .catch(() => false);

    if (exists && mode === "fail") {
        throw new ToolError(`Note already exists: ${relative} (use if_exists: "overwrite" or "append")`);
    }

    if (exists && mode === "append") {
        const previous = await readNoteFile(absolute);
        const separator = previous === "" || previous.endsWith("\n") ? "" : "\n";
        await fs.appendFile(absolute, separator + content, "utf8");
        const after = await fs.stat(absolute);
        return `Appended ${Buffer.byteLength(content, "utf8")} bytes to ${relative} (now ${after.size} bytes).`;
    }

    await writeNoteFile(absolute, content);
    return `${exists ? "Overwrote" : "Created"} ${relative} (${Buffer.byteLength(content, "utf8")} bytes).`;
}

async function toolSearchNotes({ query, folder, regex, case_sensitive, limit, max_notes } = {}) {
    if (typeof query !== "string" || query === "") {
        throw new ToolError('"query" is required');
    }

    let matcher;
    if (regex === true) {
        try {
            matcher = new RegExp(query, case_sensitive ? "" : "i");
        } catch (error) {
            throw new ToolError(`Invalid regular expression: ${error.message}`);
        }
    } else {
        const needle = case_sensitive ? query : query.toLowerCase();
        matcher = {
            test(line) {
                return (case_sensitive ? line : line.toLowerCase()).includes(needle);
            },
        };
    }

    let notes = await listNoteFiles();
    if (typeof folder === "string" && folder.trim() !== "") {
        const prefix = toPosix(path.normalize(folder.trim())).replace(/^\.\/|\/+$/g, "");
        notes = notes.filter((n) => n === prefix || n.startsWith(`${prefix}/`));
    }

    const maxMatches = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 60;
    const scanLimit = Number.isFinite(max_notes) ? Math.max(1, Math.floor(max_notes)) : 5000;

    const hits = [];
    let scanned = 0;
    let capped = notes.length > scanLimit;

    for (const note of notes.slice(0, scanLimit)) {
        scanned += 1;
        let text;
        try {
            text = await fs.readFile(path.join(VAULT, note), "utf8");
        } catch {
            continue;
        }
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i += 1) {
            if (!matcher.test(lines[i])) continue;
            const trimmed = lines[i].trim();
            hits.push(`${note}:${i + 1}: ${trimmed.length > 240 ? `${trimmed.slice(0, 240)}…` : trimmed}`);
            if (hits.length >= maxMatches) break;
        }
        if (hits.length >= maxMatches) {
            capped = capped || notes.length > scanned;
            break;
        }
    }

    if (hits.length === 0) {
        return `No matches for ${regex ? "regex" : "text"} ${JSON.stringify(query)} in ${scanned} note${scanned === 1 ? "" : "s"}.`;
    }

    const header = `${hits.length}${capped ? "+" : ""} match${hits.length === 1 ? "" : "es"} for ${JSON.stringify(query)} in ${scanned} note${scanned === 1 ? "" : "s"}.`;

    // Say why the results stopped, so "in 1 note" is not mistaken for "the
    // vault only has one matching note".
    const notesLeft = notes.length - scanned;
    const limits = [];
    if (hits.length >= maxMatches) limits.push(`hit limit ${maxMatches} reached`);
    if (notesLeft > 0) limits.push(`${notesLeft} note${notesLeft === 1 ? "" : "s"} unscanned`);
    const footer = limits.length > 0 ? `\n(${limits.join("; ")}. Narrow the query, or raise "limit"/"max_notes".)` : "";

    return `${header}\n\n${hits.join("\n")}${footer}`;
}

function parseTags(text) {
    const tags = new Set();

    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (frontmatter) {
        const block = frontmatter[1];
        const inline = /^tags:\s*\[(.*)\]\s*$/m.exec(block);
        if (inline) {
            for (const raw of inline[1].split(",")) {
                const tag = raw.trim().replace(/^["']|["']$/g, "").replace(/^#/, "");
                if (tag) tags.add(tag);
            }
        } else {
            const list = /^tags:\s*\n((?:\s*-\s*.+\n?)+)/m.exec(block);
            if (list) {
                for (const line of list[1].split("\n")) {
                    const tag = line.replace(/^\s*-\s*/, "").trim().replace(/^["']|["']$/g, "").replace(/^#/, "");
                    if (tag) tags.add(tag);
                }
            } else {
                const single = /^tags:\s*(\S+)\s*$/m.exec(block);
                if (single) {
                    for (const tag of single[1].split(",")) {
                        const clean = tag.trim().replace(/^#/, "");
                        if (clean) tags.add(clean);
                    }
                }
            }
        }
    }

    // Inline tags outside code fences, frontmatter and URLs.
    const body = frontmatter ? text.slice(frontmatter[0].length) : text;
    let inFence = false;
    for (const line of body.split("\n")) {
        if (/^\s*(```|~~~)/.test(line)) {
            inFence = !inFence;
            continue;
        }
        if (inFence) continue;
        for (const match of line.matchAll(/(^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
            tags.add(match[2]);
        }
    }

    return tags;
}

async function toolListTags({ folder, limit } = {}) {
    let notes = await listNoteFiles();
    if (typeof folder === "string" && folder.trim() !== "") {
        const prefix = toPosix(path.normalize(folder.trim())).replace(/^\.\/|\/+$/g, "");
        notes = notes.filter((n) => n === prefix || n.startsWith(`${prefix}/`));
    }

    const counts = new Map();
    for (const note of notes) {
        let text;
        try {
            text = await fs.readFile(path.join(VAULT, note), "utf8");
        } catch {
            continue;
        }
        for (const tag of parseTags(text)) {
            counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
    }

    if (counts.size === 0) return `No tags found in ${notes.length} note${notes.length === 1 ? "" : "s"}.`;

    const max = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 200;
    const rows = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const lines = rows.slice(0, max).map(([tag, count]) => `#${tag}  ${count}`);
    const suffix = rows.length > max ? `\n… ${rows.length - max} more` : "";
    return `${counts.size} distinct tags across ${notes.length} notes\n\n${lines.join("\n")}${suffix}`;
}

// ---------------------------------------------------------------------------
// Tool catalogue
// ---------------------------------------------------------------------------

const TOOLS = [
    {
        name: "list_notes",
        title: "List notes",
        description:
            "List Markdown notes in the vault as vault-relative paths. Use it to find a note before reading it, or to see everything in one folder.",
        inputSchema: {
            type: "object",
            properties: {
                folder: { type: "string", description: 'Restrict to a folder, e.g. "05 Journal".' },
                limit: { type: "integer", minimum: 1, description: "Maximum paths to return (default 500)." },
            },
            additionalProperties: false,
        },
    },
    {
        name: "list_folders",
        title: "List folders",
        description: "List the vault's folders with how many notes each contains. Good first call on an unfamiliar vault.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
        name: "read_note",
        title: "Read note",
        description: "Read one note's full Markdown content, including its YAML frontmatter.",
        inputSchema: {
            type: "object",
            properties: {
                path: { type: "string", description: 'Vault-relative path, e.g. "05 Journal/2026-11-14.md". Also accepts obsidian:// URIs.' },
            },
            required: ["path"],
            additionalProperties: false,
        },
    },
    {
        name: "search_notes",
        title: "Search notes",
        description:
            "Search note contents and return grep-style hits (path:line: text). Prefer this over listing every note to answer a question about the vault.",
        inputSchema: {
            type: "object",
            properties: {
                query: { type: "string", description: "Text to find, or a regular expression when regex is true." },
                folder: { type: "string", description: "Restrict to a folder." },
                regex: { type: "boolean", description: "Treat query as a regular expression (default false)." },
                case_sensitive: { type: "boolean", description: "Case-sensitive matching (default false)." },
                limit: { type: "integer", minimum: 1, description: "Maximum hit lines to return (default 60)." },
                max_notes: { type: "integer", minimum: 1, description: "Maximum notes to scan (default 5000)." },
            },
            required: ["query"],
            additionalProperties: false,
        },
    },
    {
        name: "list_tags",
        title: "List tags",
        description: "Count the vault's tags, from YAML frontmatter and inline #tags, most used first.",
        inputSchema: {
            type: "object",
            properties: {
                folder: { type: "string", description: "Restrict to a folder." },
                limit: { type: "integer", minimum: 1, description: "Maximum tags to return (default 200)." },
            },
            additionalProperties: false,
        },
    },
    {
        name: "write_note",
        title: "Write note",
        description:
            "Create, overwrite or append to a note. Missing parent folders are created. Use append for logs so you never clobber another agent's entry.",
        inputSchema: {
            type: "object",
            properties: {
                path: { type: "string", description: 'Vault-relative path, e.g. "05 Journal/2026-11-14.md".' },
                content: { type: "string", description: "Full Markdown content to write." },
                if_exists: {
                    type: "string",
                    enum: ["overwrite", "append", "fail"],
                    description: 'What to do when the note exists (default "overwrite").',
                },
            },
            required: ["path", "content"],
            additionalProperties: false,
        },
    },
];

const TOOL_HANDLERS = {
    list_notes: toolListNotes,
    list_folders: toolListFolders,
    read_note: toolReadNote,
    search_notes: toolSearchNotes,
    list_tags: toolListTags,
    write_note: toolWriteNote,
};

// ---------------------------------------------------------------------------
// JSON-RPC dispatch
// ---------------------------------------------------------------------------

function noteToResource(relative) {
    return {
        uri: `obsidian://${encodeURI(relative)}`,
        name: relative.replace(/\.md$/i, ""),
        title: path.posix.basename(relative, path.posix.extname(relative)),
        description: `Markdown note at ${relative}`,
        mimeType: "text/markdown",
    };
}

async function listResources({ cursor } = {}) {
    const notes = await listNoteFiles();
    const offset = Number.parseInt(cursor ?? "0", 10);
    const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
    const page = notes.slice(start, start + RESOURCE_PAGE_SIZE);

    const result = { resources: page.map(noteToResource) };
    if (start + RESOURCE_PAGE_SIZE < notes.length) {
        result.nextCursor = String(start + RESOURCE_PAGE_SIZE);
    }
    return result;
}

async function readResource({ uri } = {}) {
    if (typeof uri !== "string" || uri === "") {
        throw new ProtocolError(-32602, "uri is required");
    }
    let text, relative;
    try {
        let absolute;
        ({ absolute, relative } = resolveNotePath(uri));
        await assertNoSymlinkEscape(absolute);
        text = await readNoteFile(absolute);
    } catch (error) {
        // A refusal or a missing note is the caller's problem, not a crash:
        // answer with a plain protocol error, never a stack trace.
        if (error instanceof ToolError) throw new ProtocolError(-32602, error.message);
        if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
            throw new ProtocolError(-32002, `Resource not found: ${uri}`);
        }
        throw error;
    }
    return {
        contents: [{ uri: `obsidian://${encodeURI(relative)}`, mimeType: "text/markdown", text }],
    };
}

async function callTool({ name, arguments: args } = {}) {
    if (typeof name !== "string" || name === "") {
        throw new ProtocolError(-32602, "tools/call requires a tool name");
    }
    const handler = TOOL_HANDLERS[name];
    if (!handler) {
        throw new ProtocolError(-32602, `Unknown tool: ${name}. Available: ${Object.keys(TOOL_HANDLERS).join(", ")}`);
    }

    try {
        const text = await handler(args ?? {});
        return { content: [{ type: "text", text }], isError: false };
    } catch (error) {
        if (error instanceof ToolError || error?.code === "ENOENT" || error?.code === "EISDIR") {
            const message = error instanceof ToolError ? error.message : `Not found: ${args?.path ?? ""}`.trimEnd();
            return { content: [{ type: "text", text: message }], isError: true };
        }
        throw error;
    }
}

function negotiateProtocolVersion(requested) {
    if (typeof requested === "string" && KNOWN_PROTOCOL_VERSIONS.has(requested)) return requested;
    // Spec (lifecycle, version negotiation): for a version we do not implement,
    // answer with the latest one we do. Never echo it: that claims support we
    // lack. The client then decides whether to continue or disconnect.
    return DEFAULT_PROTOCOL_VERSION;
}

/** Handle one decoded JSON-RPC message. Returns a response, or null. */
async function dispatch(message) {
    if (message === null || typeof message !== "object" || Array.isArray(message)) {
        return errorResponse(null, -32600, "Invalid Request");
    }

    const { method, params, id } = message;
    const isNotification = id === undefined || id === null;

    if (typeof method !== "string") {
        if (message.result !== undefined || message.error !== undefined) return null; // a response to us
        return errorResponse(id ?? null, -32600, "Invalid Request: missing method");
    }

    // Notifications must never produce a response, known or not.
    if (isNotification) return null;

    try {
        switch (method) {
            case "initialize":
                return resultResponse(id, {
                    protocolVersion: negotiateProtocolVersion(params?.protocolVersion),
                    capabilities: { tools: {}, resources: {} },
                    serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
                    instructions:
                        `Markdown notes in the Obsidian vault at ${VAULT}. ` +
                        "Use list_folders and search_notes to locate notes; read_note to read one; " +
                        "write_note with if_exists=\"append\" to add to an existing note.",
                });

            case "ping":
                return resultResponse(id, {});

            case "tools/list":
                return resultResponse(id, { tools: TOOLS });

            case "tools/call":
                return resultResponse(id, await callTool(params ?? {}));

            case "resources/list":
                return resultResponse(id, await listResources(params ?? {}));

            case "resources/read":
                return resultResponse(id, await readResource(params ?? {}));

            case "resources/templates/list":
                return resultResponse(id, { resourceTemplates: [] });

            case "prompts/list":
                return resultResponse(id, { prompts: [] });

            case "completion/complete":
                return resultResponse(id, { completion: { values: [], total: 0, hasMore: false } });

            default:
                throw new ProtocolError(-32601, `Method not found: ${method}`);
        }
    } catch (error) {
        if (error instanceof ProtocolError) {
            return errorResponse(id, error.code, error.message);
        }
        // Real crashes: details to stderr for the operator, nothing internal
        // (stack, absolute paths in fs messages) to the client.
        log(`internal error on ${method}: ${error?.stack ?? error}`);
        return errorResponse(id, -32603, "Internal error");
    }
}

function resultResponse(id, result) {
    return { jsonrpc: "2.0", id, result };
}

function errorResponse(id, code, message, data) {
    const error = { code, message };
    if (data) error.data = String(data).split("\n").slice(0, 6).join("\n");
    return { jsonrpc: "2.0", id: id ?? null, error };
}

// ---------------------------------------------------------------------------
// stdio transport
// ---------------------------------------------------------------------------

function send(payload) {
    try {
        process.stdout.write(`${JSON.stringify(payload)}\n`);
    } catch (error) {
        if (error.code !== "EPIPE") log(`write failed: ${error.message}`);
    }
}

function log(message) {
    process.stderr.write(`[${SERVER_NAME}] ${message}\n`);
}

async function handleLine(line) {
    let parsed;
    try {
        parsed = JSON.parse(line);
    } catch (error) {
        send(errorResponse(null, -32700, `Parse error: ${error.message}`));
        return;
    }

    if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
            send(errorResponse(null, -32600, "Invalid Request: empty batch"));
            return;
        }
        const responses = await Promise.all(parsed.map((m) => dispatch(m)));
        const out = responses.filter(Boolean);
        if (out.length > 0) send(out);
        return;
    }

    const response = await dispatch(parsed);
    if (response) send(response);
}

function main() {
    if (process.argv.includes("--version")) {
        process.stdout.write(`${SERVER_NAME} ${SERVER_VERSION}\n`);
        process.exit(0);
    }

    if (vaultError) {
        process.stderr.write(describeSetup());
        process.exit(1);
    }

    process.stdout.on("error", (error) => {
        if (error.code === "EPIPE") process.exit(0);
    });

    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

    let queue = Promise.resolve();
    rl.on("line", (line) => {
        const trimmed = line.trim();
        if (trimmed === "") return;
        // Serialise handling so responses keep the order requests arrived in.
        queue = queue.then(() => handleLine(trimmed)).catch((error) => log(`dispatch failed: ${error.message}`));
    });

    rl.on("close", () => {
        queue.finally(() => process.exit(0));
    });

    log(`serving ${VAULT} (${SERVER_VERSION})`);
}

process.on("uncaughtException", (error) => {
    log(`fatal: ${error.stack ?? error.message}`);
    process.exit(1);
});

main();
