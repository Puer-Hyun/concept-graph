import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  buildAgyArgs,
  detectRunners,
  discoverRunnerModels,
  parseAgyModelsOutput,
  parseCodexModelsCache,
  parsePiModelsOutput,
  parseRunnerId,
  runLearningPrompt,
  sanitizeEffort,
  sanitizeModel,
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

test("parseAgyModelsOutput strips spinners/ANSI and separates fixed-effort vs open-effort models", () => {
  const raw = `\r⠋ Fetching available models...\n\rgemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)\ngemini-pro-orchestrator\tOrchestrator\n`;
  const models = parseAgyModelsOutput(raw);
  assert.equal(models.length, 2);
  assert.deepEqual(models[0], {
    id: "gemini-4-hydrogen-medium",
    label: "Gemini 4 Hydrogen (Medium)",
    efforts: [],
  });
  assert.deepEqual(models[1], {
    id: "gemini-pro-orchestrator",
    label: "Orchestrator",
  });
});

test("parsePiModelsOutput parses provider/model IDs and thinking capability", () => {
  const raw = `provider   model              context  max-out  thinking  images
local      alpha-small        32K      4K       no        no
cloud      beta-reasoner      200K     16K      yes       yes`;
  const models = parsePiModelsOutput(raw);
  assert.equal(models.length, 2);
  assert.deepEqual(models[0], {
    id: "local/alpha-small",
    label: "alpha-small (local)",
    efforts: [],
  });
  assert.equal(models[1].id, "cloud/beta-reasoner");
  assert.ok(models[1].efforts.includes("medium"));
  assert.ok(models[1].efforts.includes("high"));
});

test("parseCodexModelsCache filters hidden models and extracts effort levels", () => {
  const raw = JSON.stringify({
    models: [
      {
        slug: "codex-visible",
        display_name: "Codex Visible",
        visibility: "list",
        supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
      },
      {
        slug: "codex-hidden",
        display_name: "Hidden",
        visibility: "hide",
        supported_reasoning_levels: [{ effort: "low" }],
      },
    ],
  });
  const models = parseCodexModelsCache(raw);
  assert.equal(models.length, 1);
  assert.deepEqual(models[0], {
    id: "codex-visible",
    label: "Codex Visible",
    efforts: ["low", "medium", "high"],
  });
});

test("sanitizeModel & sanitizeEffort reject CLI injection and invalid efforts", () => {
  assert.equal(sanitizeModel(undefined), undefined);
  assert.equal(sanitizeModel("  gemini-4-hydrogen-medium "), "gemini-4-hydrogen-medium");
  assert.throws(() => sanitizeModel("--malicious-flag"), /Invalid model/);
  assert.throws(() => sanitizeModel("bad\nmodel"), /Invalid model/);

  assert.equal(sanitizeEffort(""), undefined);
  assert.equal(sanitizeEffort(" Medium "), "medium");
  assert.throws(() => sanitizeEffort("turbo"), /Invalid reasoning effort/);
});

test("discoverRunnerModels returns aliases and effortLevels for claude", async () => {
  const catalog = await discoverRunnerModels("claude");
  assert.equal(catalog.runner, "claude");
  assert.ok(catalog.models.some((m) => m.id === "sonnet"));
  assert.ok(catalog.models.some((m) => m.id === "opus"));
  assert.ok(catalog.effortLevels.includes("medium"));
});

test("buildAgyArgs places flags before --print=<prompt> and preserves leading-dash prompts", () => {
  const args = buildAgyArgs({
    prompt: "- leading dash prompt",
    model: "gemini-4-hydrogen-medium",
    effort: "medium",
  });
  assert.deepEqual(args, [
    "--output-format",
    "text",
    "--disable-slash-commands",
    "--model",
    "gemini-4-hydrogen-medium",
    "--effort",
    "medium",
    "--print=- leading dash prompt",
  ]);
  assert.ok(!args.includes("-p"));
});
