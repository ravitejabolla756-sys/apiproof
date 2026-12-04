#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createApiProofMcpServer } from './mcp-server.js';

serveStdio(createApiProofMcpServer, {
  onerror: () => process.stderr.write('APIProof MCP transport error.\n'),
});
