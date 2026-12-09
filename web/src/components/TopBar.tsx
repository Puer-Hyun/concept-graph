import { useState } from "react";
import {
  Bot,
  Download,
  LayoutGrid,
  Network,
  Plug,
  Plus,
  Settings2,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import type {
  GraphRecord,
  NodeStatus,
  RunnerId,
  RunnerInfo,
  RunnerOptions,
} from "@shared/types";
import type { LayoutDirection } from "../layout";

interface TopBarProps {
  graphs: GraphRecord[];
  activeGraphId: string | null;
  onSelectGraph: (id: string) => void;
  onCreateGraph: () => void;
  onDeleteGraph: () => void;
  runners: RunnerInfo[];
  activeRunner: RunnerId;
  runnerOptions: RunnerOptions;
  onSelectRunner: (runner: RunnerId) => void;
  onUpdateActiveRunnerSettings: (patch: {
    model?: string;
    baseUrl?: string;
    apiKey?: string;
  }) => void;
  direction: LayoutDirection;
  onToggleDirection: () => void;
  autoTidy: boolean;
  onToggleAutoTidy: () => void;
  onAutoLayout: () => void;
  statusFilter: NodeStatus | "all";
  onChangeStatusFilter: (status: NodeStatus | "all") => void;
  onOpenAskRoot: () => void;
  onExportMarkdown: () => void;
  onOpenMcpModal: () => void;
  wsConnected: boolean;
}

export function TopBar({
  graphs,
  activeGraphId,
  onSelectGraph,
  onCreateGraph,
  onDeleteGraph,
  runners,
  activeRunner,
  runnerOptions,
  onSelectRunner,
  onUpdateActiveRunnerSettings,
  direction,
  onToggleDirection,
  autoTidy,
  onToggleAutoTidy,
  onAutoLayout,
  statusFilter,
  onChangeStatusFilter,
  onOpenAskRoot,
  onExportMarkdown,
  onOpenMcpModal,
  wsConnected,
}: TopBarProps) {
  const [showSettings, setShowSettings] = useState(false);

  const activeInfo = runners.find((r) => r.id === activeRunner);
  const billingBadge =
    activeRunner === "openai-compat"
      ? runnerOptions.baseUrl &&
        !runnerOptions.baseUrl.includes("127.0.0.1") &&
        !runnerOptions.baseUrl.includes("localhost")
        ? "Remote API"
        : "Local Ollama"
      : "CLI Account";

  return (
    <header className="relative z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-800/90 bg-[#0e1420]/95 px-4 backdrop-blur">
      {/* Left: Logo + Graph Switcher */}
      <div className="flex items-center gap-2.5">
        <div className="flex items-center gap-2 pr-1">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-400">
            <Network className="h-4 w-4" />
          </div>
          <span className="hidden text-sm font-bold tracking-tight text-white sm:inline">
            ConceptGraph
          </span>
        </div>

        <select
          value={activeGraphId ?? ""}
          onChange={(e) => onSelectGraph(e.target.value)}
          className="max-w-[220px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-100 outline-none focus:border-indigo-500"
        >
          {graphs.map((g) => (
            <option key={g.id} value={g.id}>
              {g.title}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={onCreateGraph}
          title="Create new study map"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
        >
          <Plus className="h-3.5 w-3.5" />
          <span className="hidden md:inline">New Map</span>
        </button>

        {graphs.length > 1 && (
          <button
            type="button"
            onClick={onDeleteGraph}
            title="Delete current study map"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-red-500/15 hover:text-red-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Center: Runner Selector + Primary Ask */}
      <div className="flex items-center gap-2">
        <div className="relative flex items-center rounded-lg border border-slate-700 bg-slate-900/90 px-2 py-1">
          <Bot className="mr-1.5 h-3.5 w-3.5 text-indigo-400" />
          <select
            value={activeRunner}
            onChange={(e) => onSelectRunner(e.target.value as RunnerId)}
            className="bg-transparent pr-1 text-xs font-medium text-slate-100 outline-none"
          >
            {runners.map((r) => (
              <option key={r.id} value={r.id} className="bg-slate-900">
                {r.available ? "● " : "○ "}
                {r.label}
              </option>
            ))}
          </select>
          <span className="hidden rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400 lg:inline">
            {billingBadge}
          </span>
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            title="Configure active runner model & endpoint"
            className="ml-1 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>

          {showSettings && (
            <div className="absolute top-11 left-0 z-50 w-80 rounded-xl border border-slate-700 bg-[#111827] p-3.5 shadow-2xl">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  {activeInfo?.label || activeRunner} Settings
                </span>
                <button
                  type="button"
                  onClick={() => setShowSettings(false)}
                  className="text-xs text-slate-400 hover:text-white"
                >
                  Close
                </button>
              </div>
              <p className="mb-2.5 text-[11px] text-slate-400">
                Settings are stored per runner so model overrides never leak across CLIs.
              </p>
              <div className="space-y-2.5 text-xs">
                <div>
                  <label className="mb-1 block text-slate-400">
                    Model override (optional)
                  </label>
                  <input
                    type="text"
                    value={runnerOptions.model ?? ""}
                    onChange={(e) =>
                      onUpdateActiveRunnerSettings({
                        model: e.target.value || undefined,
                      })
                    }
                    placeholder={
                      activeRunner === "openai-compat"
                        ? "e.g. qwen2.5:14b"
                        : "e.g. sonnet, o3"
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100 outline-none focus:border-indigo-500"
                  />
                </div>
                {activeRunner === "openai-compat" && (
                  <>
                    <div>
                      <label className="mb-1 block text-slate-400">
                        Base URL (default: local Ollama)
                      </label>
                      <input
                        type="text"
                        value={
                          runnerOptions.baseUrl ?? "http://127.0.0.1:11434/v1"
                        }
                        onChange={(e) =>
                          onUpdateActiveRunnerSettings({
                            baseUrl: e.target.value,
                          })
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100 outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-slate-400">
                        API Key (leave empty for local Ollama)
                      </label>
                      <input
                        type="password"
                        value={runnerOptions.apiKey ?? ""}
                        onChange={(e) =>
                          onUpdateActiveRunnerSettings({
                            apiKey: e.target.value || undefined,
                          })
                        }
                        placeholder="sk-..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100 outline-none focus:border-indigo-500"
                      />
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenAskRoot}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow hover:bg-indigo-500"
        >
          <Plus className="h-3.5 w-3.5" />
          New Concept
        </button>
      </div>

      {/* Right: Filters, Layout, Export, MCP, WS */}
      <div className="flex items-center gap-1.5">
        <select
          value={statusFilter}
          onChange={(e) =>
            onChangeStatusFilter(e.target.value as NodeStatus | "all")
          }
          className="hidden rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-300 outline-none lg:block"
        >
          <option value="all">Status: All</option>
          <option value="ghost">Unexplored (Ghost)</option>
          <option value="learning">Learning</option>
          <option value="mastered">Mastered</option>
        </select>

        <button
          type="button"
          onClick={onToggleDirection}
          title="Toggle direction (Horizontal LR / Vertical TB)"
          className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700"
        >
          {direction === "LR" ? "Horizontal ⇄" : "Vertical ⇅"}
        </button>

        <button
          type="button"
          onClick={onToggleAutoTidy}
          title={
            autoTidy
              ? "Auto-Tidy ON: automatically keeps branches aligned without overlaps"
              : "Manual layout: drag cards freely (click to re-enable Auto-Tidy)"
          }
          className={`hidden rounded-lg border px-2.5 py-1.5 text-xs font-medium transition md:inline-flex ${
            autoTidy
              ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25"
              : "border-slate-700 bg-slate-800/80 text-slate-400 hover:bg-slate-700 hover:text-slate-200"
          }`}
        >
          Auto-Tidy
        </button>

        <button
          type="button"
          onClick={onAutoLayout}
          title="Tidy & save graph layout"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">Layout</span>
        </button>

        <button
          type="button"
          onClick={onExportMarkdown}
          title="Export as Markdown"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
        >
          <Download className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">MD</span>
        </button>

        <button
          type="button"
          onClick={onOpenMcpModal}
          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
        >
          <Plug className="h-3.5 w-3.5" />
          <span className="hidden md:inline">MCP Setup</span>
        </button>

        <div
          title={wsConnected ? "Live sync connected" : "Reconnecting live sync"}
          className={`flex h-7 w-7 items-center justify-center rounded-lg border ${
            wsConnected
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
              : "border-amber-500/30 bg-amber-500/10 text-amber-400"
          }`}
        >
          {wsConnected ? (
            <Wifi className="h-3.5 w-3.5" />
          ) : (
            <WifiOff className="h-3.5 w-3.5" />
          )}
        </div>
      </div>
    </header>
  );
}
