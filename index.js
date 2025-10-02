#!/usr/bin/env node
import { glob } from "glob";
import { promises as fs } from "fs";
import path from "path";

// Obsidian vault path from environment variable
const VAULT_PATH = process.env.OBSIDIAN_VAULT_PATH;
if (!VAULT_PATH) {
    throw new Error('OBSIDIAN_VAULT_PATH environment variable is required');
}

// Scan for Markdown files
let resources = [];
async function scanResources() {
    const files = await glob("**/*.md", { cwd: VAULT_PATH });
    resources = files.map(file => ({
        uri: `file://${file}`,
        name: path.basename(file, '.md'),
        description: `Markdown note: ${path.basename(file, '.md')}`,
        mimeType: "text/markdown"
    }));
}

// Tools
const tools = [
    {
        name: "list_knowledges",
        description: "List the names and URIs of all knowledges written in the vault",
        inputSchema: {
            type: "object",
            properties: {},
            required: []
        }
    },
    {
        name: "get_knowledge_by_uri",
        description: "Get contents of the knowledge resource by uri",
        inputSchema: {
            type: "object",
            properties: {
                uri: {
                    type: "string",
                    description: "URI of the knowledge resource"
                }
            },
            required: ["uri"]
        }
    },
    {
        name: "write_knowledge",
        description: "Write content to a knowledge file by uri",
        inputSchema: {
            type: "object",
            properties: {
                uri: {
                    type: "string",
                    description: "URI of the knowledge file to write (file://relative/path.md)"
                },
                content: {
                    type: "string",
                    description: "Content to write to the file"
                }
            },
            required: ["uri", "content"]
        }
    }
];

// Handle requests
async function handleRequest(request) {
    const { method, params, id } = request;

    try {
        let result;
        switch (method) {
            case "initialize":
                result = {
                    protocolVersion: "2024-11-05",
                    capabilities: {
                        resources: {},
                        tools: {}
                    },
                    serverInfo: {
                        name: "obsidian-mcp",
                        version: "1.0.0"
                    }
                };
                break;

            case "resources/list":
                result = { resources };
                break;

            case "resources/read":
                const uri = params.uri;
                if (!uri.startsWith('file://')) {
                    throw new Error('Only file:// URIs are supported');
                }
                const relativePath = uri.slice(7); // remove 'file://'
                const fullPath = path.join(VAULT_PATH, relativePath);
                const content = await fs.readFile(fullPath, 'utf-8');
                result = {
                    contents: [{
                        uri,
                        mimeType: "text/markdown",
                        text: content
                    }]
                };
                break;

            case "tools/list":
                result = { tools };
                break;

            case "tools/call":
                const { name, arguments: args } = params;
                if (name === "list_knowledges") {
                    const pattern = path.join(VAULT_PATH, "**/*.md");
                    const files = await glob(pattern);
                    const knowledges = await Promise.all(files.map(async file => {
                        const relative = path.relative(VAULT_PATH, file);
                        const stats = await fs.stat(file);
                        return {
                            name: path.basename(file, '.md'),
                            uri: `file://${relative}`,
                            size: stats.size
                        };
                    }));
                    result = {
                        content: [{
                            type: "text",
                            text: JSON.stringify(knowledges, null, 2)
                        }]
                    };
                } else if (name === "get_knowledge_by_uri") {
                    const { uri } = args;
                    if (!uri.startsWith('file://')) {
                        throw new Error('Only file:// URIs are supported');
                    }
                    const relativePath = uri.slice(7);
                    const fullPath = path.join(VAULT_PATH, relativePath);
                    const content = await fs.readFile(fullPath, 'utf-8');
                    result = {
                        content: [{
                            type: "text",
                            text: content
                        }]
                    };
                } else if (name === "write_knowledge") {
                    const { uri, content } = args;
                    if (!uri.startsWith('file://')) {
                        throw new Error('Only file:// URIs are supported');
                    }
                    const relativePath = uri.slice(7);
                    const fullPath = path.join(VAULT_PATH, relativePath);
                    // Security check: ensure path is within vault
                    if (!path.resolve(fullPath).startsWith(path.resolve(VAULT_PATH))) {
                        throw new Error('Cannot write outside vault directory');
                    }
                    await fs.writeFile(fullPath, content, 'utf-8');
                    result = {
                        content: [{
                            type: "text",
                            text: `Successfully wrote to ${uri}`
                        }]
                    };
                } else {
                    throw new Error(`Unknown tool: ${name}`);
                }
                break;

            default:
                throw new Error(`Unknown method: ${method}`);
        }

        return { jsonrpc: "2.0", id, result };
    } catch (error) {
        return { jsonrpc: "2.0", id, error: { code: -32000, message: error.message } };
    }
}

// Main
async function main() {
    await scanResources();

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', async (data) => {
        const lines = data.trim().split('\n');
        for (const line of lines) {
            if (line.trim()) {
                try {
                    const request = JSON.parse(line);
                    const response = await handleRequest(request);
                    process.stdout.write(JSON.stringify(response) + '\n');
                } catch (error) {
                    process.stdout.write(JSON.stringify({
                        jsonrpc: "2.0",
                        error: { code: -32700, message: "Parse error" },
                        id: null
                    }) + '\n');
                }
            }
        }
    });

    console.error('Obsidian MCP server running on stdio');
}

main().catch(error => {
    console.error('Failed to start server:', error);
    process.exit(1);
});