import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./config.ts", import.meta.url));

/** The config module reads the environment once, so each case gets its own process. */
function configWith(env: Record<string, string>) {
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(entry)}); let error = null; try { m.assertConfig(); } catch (e) { error = e.message; } console.log(JSON.stringify({ config: m.config, error }));`,
    ],
    { env: { PATH: process.env.PATH ?? "", SOCIAL0_MCP_NO_DOTENV: "true", ...env }, encoding: "utf8" },
  );
  return JSON.parse(run.stdout) as { config: Record<string, unknown>; error: string | null };
}

describe("config from the host's env block", () => {
  it("treats an empty SOCIAL0_API_URL as not set", () => {
    assert.equal(configWith({ SOCIAL0_API_URL: "" }).config.v1Base, "https://api.social0.app/v1");
  });

  it("SOCIAL0_MAX_RETRIES=0 turns retries off", () => {
    assert.equal(configWith({ SOCIAL0_MAX_RETRIES: "0" }).config.maxRetries, 0);
    assert.equal(configWith({ SOCIAL0_MAX_RETRIES: "x" }).config.maxRetries, 3);
  });

  it("trims a pasted key, and refuses one with a break inside without printing it", () => {
    assert.equal(configWith({ SOCIAL0_API_KEY: " sk_live_abc\n" }).config.apiKey, "sk_live_abc");
    const broken = configWith({ SOCIAL0_API_KEY: "sk_live_abc\ndef" });
    assert.match(broken.error ?? "", /SOCIAL0_API_KEY/);
    assert.doesNotMatch(broken.error ?? "", /abc|def/);
  });
});
