#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAppServer } from "./app.js";
import { startMcpServer } from "./mcp.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getArgValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function resolveStableNodePath(): string {
  if (process.platform === "darwin") {
    for (const candidate of ["/opt/homebrew/bin/node", "/usr/local/bin/node"]) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return process.execPath || "node";
}

function buildAgentSetupCommands() {
  const nodeBin = resolveStableNodePath();
  const cliPath = path.resolve(__dirname, "cli.js");
  return [
    {
      agent: "Pi",
      cmd: "pi",
      args: ["mcp", "add", "concept-graph", "--", nodeBin, cliPath, "mcp"],
    },
    {
      agent: "Claude Code",
      cmd: "claude",
      args: [
        "mcp",
        "add",
        "-s",
        "user",
        "concept-graph",
        "--",
        nodeBin,
        cliPath,
        "mcp",
      ],
    },
    {
      agent: "Codex",
      cmd: "codex",
      args: ["mcp", "add", "concept-graph", "--", nodeBin, cliPath, "mcp"],
    },
    {
      agent: "Antigravity (Agy)",
      cmd: "agy",
      args: ["mcp", "add", "concept-graph", nodeBin, cliPath, "mcp"],
    },
  ];
}

async function main() {
  const args = process.argv.slice(2);
  const subcommand = args[0] || "serve";

  if (subcommand === "mcp") {
    await startMcpServer();
    return;
  }

  if (subcommand === "setup-agents") {
    const apply = args.includes("--apply");
    const items = buildAgentSetupCommands();
    const results: Array<{ agent: string; ok: boolean; detail: string }> = [];

    console.log("ConceptGraph MCP registration commands:\n");
    for (const item of items) {
      const fullLine = `${item.cmd} ${item.args
        .map((a) => (a.includes(" ") ? `"${a}"` : a))
        .join(" ")}`;
      console.log(`# ${item.agent}`);
      console.log(fullLine);
      if (apply) {
        const res = spawnSync(item.cmd, item.args, {
          shell: false,
          stdio: "inherit",
        });
        if (res.error) {
          const detail = res.error.message;
          console.error(`  -> Failed (${item.agent}): ${detail}`);
          results.push({ agent: item.agent, ok: false, detail });
        } else if (res.status !== 0) {
          const detail = `exit code ${res.status}`;
          console.error(`  -> Failed (${item.agent}): ${detail}`);
          results.push({ agent: item.agent, ok: false, detail });
        } else {
          console.log(`  -> Registered (${item.agent})`);
          results.push({ agent: item.agent, ok: true, detail: "ok" });
        }
      }
      console.log("");
    }

    if (apply) {
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.length - okCount;
      console.log(`Summary: ${okCount} succeeded / ${failCount} failed`);
      if (failCount > 0) {
        process.exitCode = 1;
      }
    } else {
      console.log(
        "Pass --apply to register all available agents automatically: node dist/server/cli.js setup-agents --apply"
      );
    }
    return;
  }

  if (subcommand === "serve") {
    const port = Number(getArgValue(args, "--port") || process.env.PORT || 4310);
    const host = getArgValue(args, "--host") || process.env.HOST || "127.0.0.1";
    const handle = createAppServer();
    handle.server.listen(port, host, () => {
      console.log(`ConceptGraph running at http://${host}:${port}`);
    });
    const shutdown = async () => {
      await handle.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  console.error(`Unknown subcommand: ${subcommand}`);
  console.error("Usage: concept-graph <serve|mcp|setup-agents>");
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
