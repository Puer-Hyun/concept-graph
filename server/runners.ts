import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type {
  RunnerId,
  RunnerInfo,
  RunnerModelOption,
  RunnerModelsResponse,
  RunnerOptions,
} from "../shared/types.js";

export const VALID_RUNNER_IDS = [
  "pi",
  "claude",
  "codex",
  "agy",
  "openai-compat",
] as const;

const VALID_RUNNER_SET = new Set<string>(VALID_RUNNER_IDS);

export const VALID_EFFORT_LEVELS = new Set<string>([
  "none",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
]);

export function sanitizeEffort(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new Error(`Invalid reasoning effort '${String(raw)}'.`);
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return undefined;
  if (!VALID_EFFORT_LEVELS.has(normalized)) {
    throw new Error(
      `Invalid reasoning effort '${raw}'. Allowed levels: ${Array.from(VALID_EFFORT_LEVELS).join(", ")}`
    );
  }
  return normalized;
}

export function sanitizeModel(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new Error(`Invalid model '${String(raw)}'.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("-") || /[\r\n\0]/.test(trimmed)) {
    throw new Error(`Invalid model '${trimmed}'.`);
  }
  return trimmed;
}

const ANSI_ESCAPE_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;
const FIXED_EFFORT_SUFFIX_RE = /-(none|low|medium|high|xhigh|max)$/i;
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9._:/-]+$/;

function cleanCliLines(stdout: string): string[] {
  return stdout
    .replace(ANSI_ESCAPE_RE, "")
    .split("\n")
    .map((line) => {
      const segments = line.split("\r");
      return (segments[segments.length - 1] ?? "").trim();
    })
    .filter((line) => line.length > 0);
}

export function parseAgyModelsOutput(stdout: string): RunnerModelOption[] {
  const results: RunnerModelOption[] = [];
  const seen = new Set<string>();
  for (const line of cleanCliLines(stdout)) {
    if (line.includes("Fetching available models")) continue;
    const match = line.match(/^(\S+)(?:\t+|\s{2,})(.+)$/);
    const id = (match ? match[1] : line).trim();
    const label = (match ? match[2] : id).trim();
    if (!SAFE_MODEL_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    if (FIXED_EFFORT_SUFFIX_RE.test(id)) {
      results.push({ id, label, efforts: [] });
    } else {
      results.push({ id, label });
    }
  }
  return results;
}

export function parsePiModelsOutput(stdout: string): RunnerModelOption[] {
  const results: RunnerModelOption[] = [];
  const seen = new Set<string>();
  for (const line of cleanCliLines(stdout)) {
    const cols = line.split(/\s+/);
    if (cols.length < 2) continue;
    if (cols[0].toLowerCase() === "provider" && cols[1].toLowerCase() === "model") {
      continue;
    }
    const provider = cols[0];
    const model = cols[1];
    const id = `${provider}/${model}`;
    if (!SAFE_MODEL_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const thinking = cols[4]?.toLowerCase();
    const efforts =
      thinking === "yes"
        ? ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
        : [];
    results.push({
      id,
      label: `${model} (${provider})`,
      efforts,
    });
  }
  return results;
}

export function parseCodexModelsCache(rawJson: string): RunnerModelOption[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rawModels = (parsed as { models?: unknown }).models;
  if (!Array.isArray(rawModels)) return [];

  const results: RunnerModelOption[] = [];
  const seen = new Set<string>();
  for (const item of rawModels) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      slug?: unknown;
      display_name?: unknown;
      visibility?: unknown;
      supported_reasoning_levels?: unknown;
    };
    const slug = typeof rec.slug === "string" ? rec.slug.trim() : "";
    if (!slug || !SAFE_MODEL_ID_RE.test(slug) || rec.visibility === "hide") {
      continue;
    }
    if (seen.has(slug)) continue;
    seen.add(slug);
    const label =
      typeof rec.display_name === "string" && rec.display_name.trim()
        ? rec.display_name.trim()
        : slug;
    const efforts = Array.isArray(rec.supported_reasoning_levels)
      ? rec.supported_reasoning_levels
          .map((lvl) =>
            lvl && typeof lvl === "object" && typeof (lvl as { effort?: unknown }).effort === "string"
              ? (lvl as { effort: string }).effort.trim().toLowerCase()
              : ""
          )
          .filter((e) => e.length > 0 && VALID_EFFORT_LEVELS.has(e))
      : undefined;
    results.push({
      id: slug,
      label,
      ...(efforts && efforts.length > 0 ? { efforts } : {}),
    });
  }
  return results;
}

const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const modelCatalogCache = new Map<
  string,
  { expiresAt: number; value: RunnerModelsResponse }
>();

function readCodexDefaultModel(codexHome: string): string | undefined {
  const cfgPath = path.join(codexHome, "config.toml");
  if (!fs.existsSync(cfgPath)) return undefined;
  try {
    const raw = fs.readFileSync(cfgPath, "utf8");
    const match = raw.match(/^\s*model\s*=\s*"([^"\r\n]+)"/m);
    return match?.[1]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function readClaudeDefaultModel(): string | undefined {
  const cfgPath = path.join(os.homedir(), ".claude", "settings.json");
  if (!fs.existsSync(cfgPath)) return undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as {
      model?: unknown;
    };
    return typeof raw.model === "string" && raw.model.trim()
      ? raw.model.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

export async function discoverRunnerModels(
  runner: RunnerId,
  options?: { refresh?: boolean; baseUrl?: string }
): Promise<RunnerModelsResponse> {
  const cleanBaseUrl = options?.baseUrl?.trim().replace(/\/+$/, "") || "";
  const cacheKey = `${runner}:${cleanBaseUrl}`;
  const now = Date.now();
  if (!options?.refresh) {
    const cached = modelCatalogCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
  }

  let response: RunnerModelsResponse;

  if (runner === "agy") {
    const effortLevels = ["low", "medium", "high", "xhigh", "max"];
    let models: RunnerModelOption[] = [];
    const binInfo = resolveRunnerBinary("agy");
    if (binInfo.resolved) {
      try {
        const res = await spawnCli(binInfo.resolved, ["models"], {
          timeoutMs: 8_000,
        });
        if (res.code === 0 && res.stdout) {
          models = parseAgyModelsOutput(res.stdout);
        }
      } catch {
        models = [];
      }
    }
    response = {
      runner,
      models,
      effortLevels,
      effortLabel: "Effort",
    };
  } else if (runner === "pi") {
    const effortLevels = [
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ];
    let models: RunnerModelOption[] = [];
    const binInfo = resolveRunnerBinary("pi");
    if (binInfo.resolved) {
      try {
        const res = await spawnCli(binInfo.resolved, ["--list-models"], {
          timeoutMs: 8_000,
        });
        if (res.code === 0 && res.stdout) {
          models = parsePiModelsOutput(res.stdout);
        }
      } catch {
        models = [];
      }
    }
    response = {
      runner,
      models,
      effortLevels,
      effortLabel: "Thinking",
    };
  } else if (runner === "codex") {
    const codexHome =
      process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
    const defaultModel = readCodexDefaultModel(codexHome);
    let models: RunnerModelOption[] = [];
    const cachePath = path.join(codexHome, "models_cache.json");
    if (fs.existsSync(cachePath)) {
      try {
        models = parseCodexModelsCache(fs.readFileSync(cachePath, "utf8"));
      } catch {
        models = [];
      }
    }
    if (defaultModel && !models.some((m) => m.id === defaultModel)) {
      models.unshift({ id: defaultModel, label: defaultModel });
    }
    response = {
      runner,
      models,
      defaultModel,
      effortLevels: ["low", "medium", "high", "xhigh", "max"],
      effortLabel: "Effort",
    };
  } else if (runner === "claude") {
    const defaultModel = readClaudeDefaultModel();
    const models: RunnerModelOption[] = [
      { id: "sonnet", label: "Claude Sonnet (sonnet)" },
      { id: "opus", label: "Claude Opus (opus)" },
      { id: "haiku", label: "Claude Haiku (haiku)" },
    ];
    if (defaultModel && !models.some((m) => m.id === defaultModel)) {
      models.unshift({ id: defaultModel, label: defaultModel });
    }
    response = {
      runner,
      models,
      defaultModel,
      effortLevels: ["low", "medium", "high", "xhigh", "max"],
      effortLabel: "Effort",
    };
  } else {
    // openai-compat
    const envBaseUrl = (
      process.env.CONCEPT_GRAPH_OPENAI_BASE_URL || "http://127.0.0.1:11434/v1"
    ).replace(/\/+$/, "");
    const baseUrl = cleanBaseUrl || envBaseUrl;
    const defaultModel = process.env.CONCEPT_GRAPH_OPENAI_MODEL || "qwen2.5:14b";
    let models: RunnerModelOption[] = [];
    try {
      const parsedUrl = new URL(`${baseUrl}/models`);
      if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2000);
        try {
          const res = await fetch(parsedUrl.toString(), {
            signal: controller.signal,
          });
          if (res.ok) {
            const payload = (await res.json()) as {
              data?: Array<{ id?: unknown }>;
            };
            if (Array.isArray(payload.data)) {
              const seen = new Set<string>();
              for (const item of payload.data) {
                const id = typeof item?.id === "string" ? item.id.trim() : "";
                if (!id || seen.has(id)) continue;
                seen.add(id);
                models.push({ id, label: id });
              }
            }
          }
        } finally {
          clearTimeout(timer);
        }
      }
    } catch {
      models = [];
    }
    response = {
      runner,
      models,
      defaultModel,
      effortLevels: [],
    };
  }

  modelCatalogCache.set(cacheKey, {
    expiresAt: now + MODEL_CACHE_TTL_MS,
    value: response,
  });
  return response;
}

export function parseRunnerId(raw: unknown): RunnerId {
  if (raw === undefined || raw === null || raw === "") {
    return "pi";
  }
  if (typeof raw !== "string" || !VALID_RUNNER_SET.has(raw)) {
    throw new Error(
      `Invalid runner '${String(raw)}'. Allowed runners: ${VALID_RUNNER_IDS.join(", ")}`
    );
  }
  return raw as RunnerId;
}

function findExecutable(binName: string): string | null {
  if (!binName) return null;
  if (path.isAbsolute(binName)) {
    try {
      fs.accessSync(binName, fs.constants.X_OK);
      return binName;
    } catch {
      return null;
    }
  }
  const pathEntries = (process.env.PATH || "").split(path.delimiter);
  for (const dir of pathEntries) {
    if (!dir) continue;
    const candidate = path.join(dir, binName);
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {
      // continue searching
    }
  }
  return null;
}

type CliRunnerId = Exclude<RunnerId, "openai-compat">;

function resolveRunnerBinary(runner: CliRunnerId): {
  command: string;
  resolved: string | null;
} {
  const envMap: Record<CliRunnerId, string | undefined> = {
    pi: process.env.PI_BIN,
    claude: process.env.CLAUDE_BIN,
    codex: process.env.CODEX_BIN,
    agy: process.env.AGY_BIN,
  };
  if (!Object.prototype.hasOwnProperty.call(envMap, runner)) {
    throw new Error(`Unsupported CLI runner: ${runner}`);
  }
  const cmd = envMap[runner] || runner;
  return { command: cmd, resolved: findExecutable(cmd) };
}

export async function detectRunners(): Promise<RunnerInfo[]> {
  const pi = resolveRunnerBinary("pi");
  const claude = resolveRunnerBinary("claude");
  const codex = resolveRunnerBinary("codex");
  const agy = resolveRunnerBinary("agy");

  return [
    {
      id: "pi",
      label: "Pi Agent",
      available: Boolean(pi.resolved),
      command: pi.resolved || pi.command,
      description: "Reuse your local Pi CLI auth/models (--no-session --no-tools)",
      billingKind: "cli-account",
    },
    {
      id: "claude",
      label: "Claude Code",
      available: Boolean(claude.resolved),
      command: claude.resolved || claude.command,
      description: "Reuse your local Claude CLI auth/models (-p --no-session-persistence)",
      billingKind: "cli-account",
    },
    {
      id: "codex",
      label: "Codex CLI",
      available: Boolean(codex.resolved),
      command: codex.resolved || codex.command,
      description: "Reuse your local Codex CLI auth/models (codex exec --ephemeral)",
      billingKind: "cli-account",
    },
    {
      id: "agy",
      label: "Antigravity (Agy)",
      available: Boolean(agy.resolved),
      command: agy.resolved || agy.command,
      description: "Reuse your local Agy CLI auth/models (--output-format text --print)",
      billingKind: "cli-account",
    },
    {
      id: "openai-compat",
      label: "Ollama / OpenAI-Compatible",
      available: true,
      command: "HTTP /v1/chat/completions",
      description:
        "Local Ollama (free, default http://127.0.0.1:11434/v1) or custom remote endpoint",
      billingKind: "local-http",
    },
  ];
}

interface SpawnResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

function spawnCli(
  bin: string,
  args: string[],
  options: { stdinText?: string; timeoutMs: number }
): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      shell: false,
      cwd: os.tmpdir(),
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(
        new Error(
          `Runner timed out after ${Math.round(options.timeoutMs / 1000)}s`
        )
      );
    }, options.timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });

    if (options.stdinText !== undefined) {
      child.stdin.write(options.stdinText);
    }
    child.stdin.end();
  });
}

export function buildAgyArgs(params: {
  prompt: string;
  model?: string;
  effort?: string;
}): string[] {
  const args = ["--output-format", "text", "--disable-slash-commands"];
  if (params.model) args.push("--model", params.model);
  if (params.effort) args.push("--effort", params.effort);
  args.push(`--print=${params.prompt}`);
  return args;
}

export interface RunLearningPromptParams extends RunnerOptions {
  systemPrompt: string;
  prompt: string;
  timeoutMs?: number;
}

export async function runLearningPrompt(
  params: RunLearningPromptParams
): Promise<{ text: string; runner: RunnerId }> {
  const timeoutMs = params.timeoutMs ?? 120_000;
  const runner = parseRunnerId(params.runner);
  const model = sanitizeModel(params.model);
  const effort = sanitizeEffort(params.effort);

  if (runner === "openai-compat") {
    const envBaseUrl = (
      process.env.CONCEPT_GRAPH_OPENAI_BASE_URL || "http://127.0.0.1:11434/v1"
    ).replace(/\/+$/, "");
    const requestedBaseUrl = params.baseUrl?.trim().replace(/\/+$/, "");
    const baseUrl = requestedBaseUrl || envBaseUrl;

    const resolvedModel =
      model || process.env.CONCEPT_GRAPH_OPENAI_MODEL || "qwen2.5:14b";

    // Never leak server env API key to a caller-specified arbitrary URL
    const isDefaultEndpoint = !requestedBaseUrl || requestedBaseUrl === envBaseUrl;
    const apiKey =
      params.apiKey ||
      (isDefaultEndpoint ? process.env.CONCEPT_GRAPH_OPENAI_API_KEY || "" : "");

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: resolvedModel,
          messages: [
            { role: "system", content: params.systemPrompt },
            { role: "user", content: params.prompt },
          ],
          temperature: 0.4,
        }),
      });
      const rawBody = await res.text();
      if (!res.ok) {
        throw new Error(
          `OpenAI-compatible endpoint error (${res.status}): ${rawBody.slice(0, 300)}`
        );
      }
      const data = JSON.parse(rawBody) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content?.trim();
      if (!content) {
        throw new Error("OpenAI-compatible endpoint returned empty content.");
      }
      return { text: content, runner };
    } finally {
      clearTimeout(timer);
    }
  }

  const binInfo = resolveRunnerBinary(runner);
  if (!binInfo.resolved) {
    throw new Error(
      `Runner CLI '${runner}' not found on PATH (checked '${binInfo.command}').`
    );
  }
  const bin = binInfo.resolved;

  if (runner === "pi") {
    const args = [
      "-p",
      "--no-session",
      "--no-tools",
      "--no-extensions",
      "--mode",
      "text",
      "--system-prompt",
      params.systemPrompt,
    ];
    if (model) args.push("--model", model);
    if (effort) args.push("--thinking", effort);
    args.push(params.prompt);
    const res = await spawnCli(bin, args, { timeoutMs });
    const text = res.stdout.trim();
    if (res.code !== 0) {
      throw new Error(
        `pi exited with code ${res.code}: ${(res.stderr || res.stdout).slice(0, 400)}`
      );
    }
    if (!text) {
      throw new Error("Runner 'pi' returned empty output.");
    }
    return { text, runner };
  }

  if (runner === "claude") {
    const args = [
      "-p",
      "--no-session-persistence",
      "--output-format",
      "text",
      "--tools",
      "",
      "--system-prompt",
      params.systemPrompt,
    ];
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    args.push(params.prompt);
    const res = await spawnCli(bin, args, { timeoutMs });
    const text = res.stdout.trim();
    if (res.code !== 0) {
      throw new Error(
        `claude exited with code ${res.code}: ${(res.stderr || res.stdout).slice(0, 400)}`
      );
    }
    if (!text) {
      throw new Error("Runner 'claude' returned empty output.");
    }
    return { text, runner };
  }

  if (runner === "codex") {
    const tmpOut = path.join(
      os.tmpdir(),
      `concept-graph-codex-${crypto.randomUUID()}.txt`
    );
    const args = [
      "exec",
      "--skip-git-repo-check",
      "--ephemeral",
      "--color",
      "never",
      "-o",
      tmpOut,
    ];
    if (model) args.push("--model", model);
    if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
    args.push("-");
    const combinedPrompt = `${params.systemPrompt}\n\n---\n\n${params.prompt}`;
    try {
      const res = await spawnCli(bin, args, {
        stdinText: combinedPrompt,
        timeoutMs,
      });
      let output = "";
      if (fs.existsSync(tmpOut)) {
        output = fs.readFileSync(tmpOut, "utf8").trim();
      }
      if (!output) output = res.stdout.trim();
      if (res.code !== 0) {
        throw new Error(
          `codex exited with code ${res.code}: ${(res.stderr || output).slice(0, 400)}`
        );
      }
      if (!output) {
        throw new Error("Runner 'codex' returned empty output.");
      }
      return { text: output, runner };
    } finally {
      try {
        if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
      } catch {
        // ignore cleanup error
      }
    }
  }

  // agy
  const combinedPrompt = `${params.systemPrompt}\n\n---\n\n${params.prompt}`;
  const args = buildAgyArgs({ prompt: combinedPrompt, model, effort });
  const res = await spawnCli(bin, args, { timeoutMs });
  const text = res.stdout.trim();
  if (res.code !== 0) {
    throw new Error(
      `agy exited with code ${res.code}: ${(res.stderr || res.stdout).slice(0, 400)}`
    );
  }
  if (!text) {
    throw new Error("Runner 'agy' returned empty output.");
  }
  return { text, runner };
}
