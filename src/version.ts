/**
 * The version this server reports in `initialize` (serverInfo.version).
 * It must equal `version` in package.json and both versions in server.json:
 * src/metadata.test.ts fails the build when they drift.
 */
export const SERVER_VERSION = "0.6.2";
