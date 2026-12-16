#!/usr/bin/env node
// Runs the Imperion MCP server over stdio. Settings: IMPERION_ENGINE_URL (the engine's API root), IMPERION_RPC_URL (optional).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

await createServer().connect(new StdioServerTransport());
