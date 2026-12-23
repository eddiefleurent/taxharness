import { fileURLToPath } from "node:url";

export const MCP_LOCAL_SERVER = fileURLToPath(new URL("../../src/mcp/server.ts", import.meta.url));
