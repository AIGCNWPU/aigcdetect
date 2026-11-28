import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadEnvFile } from './env.mjs';
import { createMcpServer } from './mcp-app.mjs';
import { createRuntime } from './runtime.mjs';

process.env.MCP_PROFILE ||= 'local';
loadEnvFile();
const server = createMcpServer(createRuntime());
await server.connect(new StdioServerTransport());
