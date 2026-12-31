# Releasing @social0/mcp

The MCP Registry does not follow npm on its own. A version reaches the
registry only when `server.json` is published there after the npm release.
0.6.1 and 0.6.2 skipped that step, so the registry still lists 0.6.0.

1. Bump the version in all four places: `package.json`, `server.json`
   (`version` and `packages[0].version`) and `src/version.ts`.
   `npm test` fails while they differ (`src/metadata.test.ts`).
2. Add the release to `CHANGELOG.md`.
3. `npm test && npm run typecheck && npm run build`
4. `npm publish` (runs the build again via `prepublishOnly`).
5. Publish `server.json` to the registry with
   [`mcp-publisher`](https://github.com/modelcontextprotocol/registry):

   ```bash
   mcp-publisher login github
   mcp-publisher publish
   ```

   Log in as the GitHub account that owns the `io.github.Abhishek-B-R`
   namespace. GitHub Actions OIDC in this repository would authenticate as
   `io.github.indiefleet` and cannot publish under the current name.
   The registry checks that the npm version exists and that its
   `package.json` `mcpName` equals `server.json` `name`, so publish to npm
   first.

## The `social0-mcp` alias

`alias/social0-mcp` is a separate npm package for people who still run
`npx social0-mcp`. It installs the newest `@social0/mcp` below 1.0, so it does
not need a release each time. The published 0.5.0 pins `@social0/mcp` 0.5.0:
publish the alias once (`cd alias/social0-mcp && npm publish`) to move those
users on.
