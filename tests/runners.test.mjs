import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  detectRunners,
  parseRunnerId,
  runLearningPrompt,
} from "../dist/server/runners.js";

test("detectRunners finds local agent CLIs and openai-compat with billingKind", async () => {
  const runners = await detectRunners();
  const byId = new Map(runners.map((r) => [r.id, r]));

  assert.equal(byId.get("openai-compat")?.available, true);
  assert.equal(byId.get("openai-compat")?.billingKind, "local-http");
  assert.equal(byId.get("pi")?.billingKind, "cli-account");
  assert.ok(byId.has("claude"));
  assert.ok(byId.has("codex"));
  assert.ok(byId.has("agy"));
});

test("parseRunnerId validates allowlist", () => {
  assert.equal(parseRunnerId(undefined), "pi");
  assert.equal(parseRunnerId("claude"), "claude");
  assert.throws(() => parseRunnerId("/bin/sh"), /Invalid runner/);
  assert.throws(() => parseRunnerId("unknown-bin"), /Invalid runner/);
});

test("runLearningPrompt works with openai-compat and does not leak env API key to custom baseUrl", async () => {
  let receivedAuth = null;
  const mockServer = http.createServer((req, res) => {
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      receivedAuth = req.headers.authorization || null;
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body);
        assert.equal(parsed.model, "test-model");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: `### 테스트 응답\n\n\`\`\`concept-graph-meta\n{"title":"테스트","summary":"요약","subconcepts":[]}\n\`\`\``,
                },
              },
            ],
          })
        );
      });
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const addr = mockServer.address();
  const prevEnvKey = process.env.CONCEPT_GRAPH_OPENAI_API_KEY;
  process.env.CONCEPT_GRAPH_OPENAI_API_KEY = "sk-should-not-leak";

  try {
    const res = await runLearningPrompt({
      runner: "openai-compat",
      baseUrl: `http://127.0.0.1:${addr.port}/v1`,
      model: "test-model",
      systemPrompt: "sys",
      prompt: "hello",
    });
    assert.equal(res.runner, "openai-compat");
    assert.ok(res.text.includes("테스트 응답"));
    assert.equal(receivedAuth, null);
  } finally {
    if (prevEnvKey === undefined) delete process.env.CONCEPT_GRAPH_OPENAI_API_KEY;
    else process.env.CONCEPT_GRAPH_OPENAI_API_KEY = prevEnvKey;
    await new Promise((resolve) => mockServer.close(resolve));
  }
});
