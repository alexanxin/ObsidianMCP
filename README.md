# Obsidian MCP Server

A Model Context Protocol (MCP) server that enables AI assistants to interact with Obsidian knowledge bases. This server provides read and write access to Markdown notes in your Obsidian vault, allowing AI models to query, read, and create notes seamlessly.

## 🌟 Features

- **Read Access**: List all notes and read their content
- **Write Access**: Create new notes or update existing ones
- **Secure**: Relative URIs prevent exposing full file system paths
- **Multi-Platform**: Works with Claude Desktop, Gemini CLI, Qwen CLI, and Kilo Code
- **Configurable**: Vault path set via environment variables

## 📋 Prerequisites

- Node.js (v16.0.0 or higher)
- An Obsidian vault with Markdown files
- One of the supported AI CLIs (Claude Desktop, Gemini CLI, Qwen CLI, or Kilo Code)

## 🚀 Quick Start

### 1. Clone and Install

```bash
git clone <repository-url>
cd obsidian-mcp
npm install
```

### 2. Configure Your Vault Path

Set the `OBSIDIAN_VAULT_PATH` environment variable to point to your Obsidian vault:

```bash
export OBSIDIAN_VAULT_PATH="/path/to/your/obsidian/vault"
```

### 3. Test the Server

```bash
node index.js
```

You should see: "Obsidian MCP server running on stdio"

## ⚙️ Configuration

### For Kilo Code

Add to `~/Library/Application Support/Code/User/globalStorage/kilocode.kilo-code/settings/mcp_settings.json`:

```json
{
  "mcpServers": {
    "obsidian-mcp": {
      "command": "node",
      "args": ["/path/to/obsidian-mcp/index.js"],
      "env": {
        "OBSIDIAN_VAULT_PATH": "/path/to/your/vault"
      }
    }
  }
}
```

### For Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "obsidian-mcp": {
      "command": "node",
      "args": ["/path/to/obsidian-mcp/index.js"],
      "env": {
        "OBSIDIAN_VAULT_PATH": "/path/to/your/vault"
      }
    }
  }
}
```

### For Gemini CLI

Add to `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "obsidian-mcp": {
      "command": "node",
      "args": ["/path/to/obsidian-mcp/index.js"],
      "env": {
        "OBSIDIAN_VAULT_PATH": "/path/to/your/vault"
      }
    }
  }
}
```

### For Qwen CLI

Add to `~/.qwen/settings.json`:

```json
{
  "mcpServers": {
    "obsidian-mcp": {
      "command": "node",
      "args": ["/path/to/obsidian-mcp/index.js"],
      "env": {
        "OBSIDIAN_VAULT_PATH": "/path/to/your/vault"
      }
    }
  }
}
```

## 🛠️ Tools Available

### list_knowledges

Lists all Markdown notes in your vault with metadata.

**Parameters**: None

**Response**: Array of objects with `name`, `uri`, and `size` for each note.

**Example**:

```json
[
  {
    "name": "My Note",
    "uri": "file://My Note.md",
    "size": 1024
  }
]
```

### get_knowledge_by_uri

Reads the content of a specific note.

**Parameters**:

- `uri` (string): The URI of the note to read (e.g., "file://My Note.md")

**Response**: The full text content of the note.

### write_knowledge

Creates or updates a note.

**Parameters**:

- `uri` (string): The URI for the note (e.g., "file://New Note.md")
- `content` (string): The Markdown content to write

**Response**: Success confirmation message.

## 💡 Usage Examples

### In Claude Desktop

```
Can you list all my Obsidian notes?
Read the content of my Daily Notes
Create a new note about machine learning
```

### In Gemini CLI

```
gemini "summarize my notes about AI"
gemini "create a note with project ideas"
```

### In Qwen CLI

```
qwen "analyze my research notes"
qwen "write a summary of my daily notes"
```

### In Kilo Code

```
List my Obsidian notes
Read my project documentation
Create a new meeting note
```

## 🔒 Security

- **Local Only**: Server runs locally with stdio communication - no network exposure
- **Path Validation**: All file operations are validated to stay within your vault directory
- **Relative URIs**: AI models only see relative paths, not your full file system structure
- **Environment Variables**: Vault path configured per CLI, not hardcoded

## 🐛 Troubleshooting

### Server Won't Start

- Ensure `OBSIDIAN_VAULT_PATH` environment variable is set
- Check that the vault path exists and contains Markdown files
- Verify Node.js version (≥16.0.0)

### Tools Not Available

- Restart your AI CLI application
- Check that the MCP configuration is valid JSON
- Ensure the server script path is correct

### Permission Errors

- Make sure the vault directory is readable/writable
- Check file permissions on `index.js` (should be executable)

### Path Issues

- Use absolute paths for `OBSIDIAN_VAULT_PATH`
- Ensure the path doesn't contain special characters that need escaping

## 📁 Project Structure

```
obsidian-mcp/
├── index.js          # Main MCP server implementation
├── package.json      # Node.js dependencies and scripts
├── requirements.txt  # Python dependencies (alternative implementation)
├── server.py         # Python implementation (alternative)
└── README.md         # This file
```

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Test thoroughly
5. Submit a pull request

## 📄 License

MIT License - see LICENSE file for details.

## 🙏 Acknowledgments

- Based on the [Model Context Protocol](https://modelcontextprotocol.github.io) specification
- Inspired by the original Python implementation from the MCP documentation
- Thanks to the Obsidian community for the amazing knowledge management tool

---

**Note**: This is an unofficial MCP server implementation. It provides a bridge between AI assistants and Obsidian vaults for enhanced productivity and knowledge management.
