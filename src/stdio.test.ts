/** The real server process over stdin and stdout. */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

it("a 15 MB upload as base64 gets an answer, and the server is still there afterwards", async () => {
  const api = createServer((_req, res) => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "invalid_media", message: "Refused by the test." } }));
  });
  await new Promise<void>((ready) => api.listen(0, "127.0.0.1", ready));
  const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./index.ts", import.meta.url))], {
    env: { ...process.env, SOCIAL0_MCP_NO_DOTENV: "true", SOCIAL0_API_KEY: "sk_live_test", SOCIAL0_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}` },
    stdio: ["pipe", "pipe", "inherit"],
  });
  try {
    const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const ask = async (id: number, method: string, params: object) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      const { value, done } = await answers.next();
      assert.equal(done, false, "the server stopped");
      const answer = JSON.parse(value as string) as { id: number; result: any };
      assert.equal(answer.id, id);
      return answer.result;
    };
    await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    const png = Buffer.alloc(15 * 1024 * 1024);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    const upload = await ask(2, "tools/call", { name: "upload_media", arguments: { data: png.toString("base64"), filename: "a.png" } });
    assert.match(upload.content[0].text, /Refused by the test/);
    assert.ok((await ask(3, "tools/list", {})).tools.length > 30);
  } finally {
    child.kill();
    api.close();
  }
});
