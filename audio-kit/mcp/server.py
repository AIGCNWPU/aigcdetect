# /// script
# requires-python = ">=3.11"
# dependencies = ["mcp>=1.28,<2", "httpx>=0.27,<1"]
# ///
"""Compatibility entry point for existing local stdio configurations.

The public remote MCP is served by api/server.py at /mcp.
"""
from stdio import mcp
if __name__ == '__main__':
    mcp.run(transport='stdio')
