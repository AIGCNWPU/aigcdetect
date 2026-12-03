import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadEnvFile } from './env.mjs';
import { createMcpServer } from './mcp/app.mjs';
import { createRuntime } from './runtime.mjs';

loadEnvFile();
process.env.MCP_PROFILE ||= 'local';
const server = createMcpServer(createRuntime());
await server.connect(new StdioServerTransport());
