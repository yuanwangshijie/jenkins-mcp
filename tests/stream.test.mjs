import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { JenkinsClient } from "../dist/jenkins.js";
import { registerTools } from "../dist/tools/index.js";

test("console streaming keeps bounded head and tail buffers", async () => {
  const body = "HEAD-" + "x".repeat(5000) + "-TAIL";
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    const client = new JenkinsClient({
      baseUrl: `http://127.0.0.1:${address.port}`,
      timeoutMs: 2000,
    });
    const tail = await client.streamText("/console", { mode: "tail", maxBytes: 1024 });
    assert.equal(tail.truncated, true);
    assert.equal(Buffer.byteLength(tail.text), 1024);
    assert.match(tail.text, /-TAIL$/);
    const head = await client.streamText("/console", { mode: "head", maxBytes: 1024 });
    assert.equal(head.truncated, true);
    assert.equal(Buffer.byteLength(head.text), 1024);
    assert.match(head.text, /^HEAD-/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("all tool schemas register with the current MCP SDK", () => {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  assert.doesNotThrow(() =>
    registerTools(server, {}, {
      jenkins: [],
      allowWrite: true,
      maxListItems: 50,
      maxLogLines: 200,
      timeoutMs: 1000,
    }),
  );
});
