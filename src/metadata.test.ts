/**
 * Release metadata the MCP Registry, npm and MCP hosts read. The server
 * reported "0.6.0" in `initialize` through 0.6.1 and 0.6.2 because the
 * version was a literal in tools/index.ts that nobody bumped.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_API_URL = "http://api.test";

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { createMcpServer } = await import("./tools/index.js");
const { SERVER_VERSION } = await import("./version.js");

type Pkg = { name: string; version: string; mcpName: string; files: string[]; repository: { url: string } };
type ServerJson = {
  name: string;
  description: string;
  version: string;
  repository: { url: string };
  packages: { registryType: string; identifier: string; version: string }[];
};

const readJson = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as T;
const pkg = readJson<Pkg>("../package.json");
const server = readJson<ServerJson>("../server.json");
const npmPackage = server.packages.find((p) => p.registryType === "npm");

/** The old name must not hold its users on an old release. */
it("the social0-mcp alias installs the current @social0/mcp", () => {
  const alias = JSON.parse(readFileSync(new URL("../alias/social0-mcp/package.json", import.meta.url), "utf8"));
  assert.equal(alias.dependencies["@social0/mcp"], ">=0.6.2 <1");
});

describe("release metadata", () => {
  it("uses one version everywhere", () => {
    assert.equal(SERVER_VERSION, pkg.version, "src/version.ts vs package.json");
    assert.equal(server.version, pkg.version, "server.json version vs package.json");
    assert.equal(npmPackage?.version, pkg.version, "server.json packages[npm].version vs package.json");
  });

  it("names the npm package and registry entry the way the registry checks them", () => {
    assert.equal(npmPackage?.identifier, pkg.name);
    // The registry verifies a published npm package by its package.json mcpName.
    assert.equal(pkg.mcpName, server.name);
    assert.ok(server.description.length <= 100, "registry descriptions are capped at 100 characters");
    assert.equal(`git+${server.repository.url}.git`, pkg.repository.url);
    assert.ok(pkg.files.includes("server.json"));
  });

  it("reports the package version in initialize", async () => {
    const mcp = createMcpServer();
    const client = new Client({ name: "test", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.connect(a), client.connect(b)]);
    assert.equal(client.getServerVersion()?.version, pkg.version);
  });
});
