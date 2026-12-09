import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { RunnerId, RunnerInfo, RunnerOptions } from "../shared/types.js";

export const VALID_RUNNER_IDS = [
  "pi",
  "claude",
  "codex",
  "agy",
  "openai-compat",
] as const;

const VALID_RUNNER_SET = new Set<string>(VALID_RUNNER_IDS);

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
      description: "Reuse your local Agy CLI auth/models (-p --output-format text)",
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

  if (runner === "openai-compat") {
    const envBaseUrl = (
      process.env.CONCEPT_GRAPH_OPENAI_BASE_URL || "http://127.0.0.1:11434/v1"
    ).replace(/\/+$/, "");
    const requestedBaseUrl = params.baseUrl?.trim().replace(/\/+$/, "");
    const baseUrl = requestedBaseUrl || envBaseUrl;

    const model =
      params.model || process.env.CONCEPT_GRAPH_OPENAI_MODEL || "qwen2.5:14b";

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
          model,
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
    if (params.model) args.push("--model", params.model);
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
    if (params.model) args.push("--model", params.model);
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
    if (params.model) args.push("--model", params.model);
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
  const args = ["-p", "--output-format", "text", "--disable-slash-commands"];
  if (params.model) args.push("--model", params.model);
  const combinedPrompt = `${params.systemPrompt}\n\n---\n\n${params.prompt}`;
  args.push(combinedPrompt);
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
