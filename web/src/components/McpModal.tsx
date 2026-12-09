import { useEffect, useState } from "react";
import { Check, Copy, Plug, X } from "lucide-react";
import type { RunnerInfo, ServerInfo } from "@shared/types";
import { api } from "../api";

interface McpModalProps {
  open: boolean;
  onClose: () => void;
  runners: RunnerInfo[];
  activeGraphId: string | null;
}

export function McpModal({
  open,
  onClose,
  runners,
  activeGraphId,
}: McpModalProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [info, setInfo] = useState<ServerInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    api
      .getInfo()
      .then(setInfo)
      .catch(() => {});
  }, [open]);

  if (!open) return null;

  const cliPath = info?.cliPath || "dist/server/cli.js";
  const quotedCli = cliPath.includes(" ") ? `"${cliPath}"` : cliPath;

  const commands = [
    {
      id: "setup",
      label: "Register all 4 agents at once",
      cmd: "pnpm setup-agents -- --apply",
    },
    {
      id: "pi",
      label: "Pi CLI MCP registration",
      cmd: `pi mcp add concept-graph -- node ${quotedCli} mcp`,
    },
    {
      id: "claude",
      label: "Claude Code MCP registration",
      cmd: `claude mcp add -s user concept-graph -- node ${quotedCli} mcp`,
    },
    {
      id: "codex",
      label: "Codex CLI MCP registration",
      cmd: `codex mcp add concept-graph -- node ${quotedCli} mcp`,
    },
    {
      id: "agy",
      label: "Antigravity (Agy) MCP registration",
      cmd: `agy mcp add concept-graph node ${quotedCli} mcp`,
    },
  ];

  const promptExample = activeGraphId
    ? `Use concept-graph MCP (graphId "${activeGraphId}") to break down what we just discussed into structured nodes using create_node and branch_concepts.`
    : `Create a new study map in concept-graph MCP and break down this topic into structured concept nodes.`;

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-700 bg-[#0f1624] p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Plug className="h-5 w-5 text-emerald-400" />
            <h2 className="text-base font-bold text-white">
              Two-Way Agent Sync (Pi / Claude / Codex / Agy)
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-3 text-xs leading-relaxed text-slate-300">
          When <strong>Pi, Claude Code, Codex, or Agy</strong> calls{" "}
          <code className="rounded bg-slate-800 px-1 py-0.5 text-indigo-300">
            create_node
          </code>
          ,{" "}
          <code className="rounded bg-slate-800 px-1 py-0.5 text-indigo-300">
            branch_concepts
          </code>
          ,{" "}
          <code className="rounded bg-slate-800 px-1 py-0.5 text-indigo-300">
            split_node
          </code>
          , or{" "}
          <code className="rounded bg-slate-800 px-1 py-0.5 text-indigo-300">
            set_edge_context_mode
          </code>{" "}
          over MCP, this canvas updates live via WebSocket.
        </p>

        {info && (
          <div className="mb-4 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2 font-mono text-[10px] text-slate-400">
            DB: {info.dbPath}
          </div>
        )}

        <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {runners.map((r) => (
            <div
              key={r.id}
              className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs"
            >
              <span className="font-medium text-slate-200">{r.label}</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  r.available
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-slate-800 text-slate-500"
                }`}
              >
                {r.available ? "Detected" : "Not found"}
              </span>
            </div>
          ))}
        </div>

        <div className="space-y-3">
          {commands.map((c) => (
            <div
              key={c.id}
              className="rounded-xl border border-slate-800 bg-slate-950/80 p-3"
            >
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-300">
                  {c.label}
                </span>
                <button
                  type="button"
                  onClick={() => copyText(c.id, c.cmd)}
                  className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                >
                  {copiedKey === c.id ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto text-[11px] text-indigo-200">
                <code>{c.cmd}</code>
              </pre>
            </div>
          ))}
        </div>

        <div className="mt-5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3.5">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-xs font-semibold text-indigo-200">
              Example prompt for your agent
            </span>
            <button
              type="button"
              onClick={() => copyText("prompt", promptExample)}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-500/20 px-2 py-1 text-[11px] text-indigo-200 hover:bg-indigo-500/30"
            >
              {copiedKey === "prompt" ? (
                <>
                  <Check className="h-3 w-3 text-emerald-300" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  Copy Prompt
                </>
              )}
            </button>
          </div>
          <p className="text-xs text-slate-200">{promptExample}</p>
        </div>
      </div>
    </div>
  );
}
