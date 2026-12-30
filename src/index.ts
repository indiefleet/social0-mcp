#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { assertConfig } from "./config.js";
import { createMcpServer } from "./tools/index.js";
import { logVerbose } from "./utils/index.js";

/**
 * Room for one upload_media call with 20 MB of file as base64. The SDK's own limit is 10 MB, and
 * past it the server stops, without a word and with every tool in it.
 */
const MAX_MESSAGE_BYTES = 30 * 1024 * 1024;

async function main(): Promise<void> {
  assertConfig();

  const server = createMcpServer();
  server.onerror = (error) => console.error("Social0 MCP server:", error.message);
  const transport = new StdioServerTransport(undefined, undefined, { maxBufferSize: MAX_MESSAGE_BYTES });

  logVerbose("Starting Social0 MCP server on stdio");

  await server.connect(transport);
}

main().catch((error) => {
  console.error(
    "Social0 MCP server failed to start:",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
