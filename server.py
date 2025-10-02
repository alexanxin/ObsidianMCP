#!/usr/bin/env python3
import os
import glob
from urllib.parse import unquote
from mcp.server.fastmcp import FastMCP
from mcp import types
import aiofiles

# Obsidian vault path
VAULT_PATH = "/Users/aleksandar/Dropbox/Personal/obsidian/Dropbox Obsidian Main Vault"

class MarkdownResource(types.Resource):
    size: int = -1

    async def read(self) -> str | bytes:
        uri = str(self.uri)
        if not uri.startswith("file://"):
            raise ValueError(f"Only file resource permits. got uri({uri})")

        path = uri[len('file://'):]
        file_path = os.path.join(VAULT_PATH, unquote(path)).lower()

        if not os.path.exists(file_path):
            raise ValueError(f"file_path({file_path}) not exists")

        async with aiofiles.open(file_path, 'r') as fd:
            contents = await fd.read()

        return contents

class KnowledgeVault:
    def __init__(self):
        self.app = FastMCP("obsidian-mcp")
        self.resource_map = {}
        self._init_resources()
        self._init_tools()

    def _init_resources(self):
        file_list = glob.glob(os.path.join(VAULT_PATH, '**/*.md'), recursive=True)
        self.resource_map = {}
        for path in file_list:
            path = path.lower()
            uri = f"file://{os.path.relpath(path, start=VAULT_PATH)}".lower()

            rsrc = MarkdownResource(
                uri=uri,
                name=os.path.basename(path).split('.')[0],
                mime_type="text/markdown",
                size=os.path.getsize(path)
            )
            self.resource_map[uri] = rsrc
            self.app.add_resource(rsrc)

    def _init_tools(self):
        @self.app.tool()
        async def list_knowledges() -> list[dict[str, str]]:
            '''List the names and URIs of all knowledges written in the vault
            '''
            return [{'name': rsrc.name, 'uri': rsrc.uri, 'size': rsrc.size} for rsrc in self.resource_map.values()]

        @self.app.tool()
        async def get_knowledge_by_uri(uri: str) -> str:
            '''Get contents of the knowledge resource by uri
            '''
            uri = unquote(uri)
            rsrc = self.resource_map.get(uri.lower(), None)
            if not rsrc:
                raise ValueError(f"Not registered resource URI: {uri}")
            return await rsrc.read()

    def run(self):
        self.app.run(transport='stdio')

if __name__ == '__main__':
    app = KnowledgeVault()
    app.run()