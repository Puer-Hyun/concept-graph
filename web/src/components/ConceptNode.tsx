import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  Loader2,
  Scissors,
  Sparkles,
} from "lucide-react";
import type { ConceptNodeRecord } from "@shared/types";

export interface ConceptFlowNodeData extends Record<string, unknown> {
  record: ConceptNodeRecord;
  isBusy: boolean;
  isContextAncestor: boolean;
  isSelectedNode: boolean;
  messageCount: number;
  direction: "LR" | "TB";
  onExpand: (node: ConceptNodeRecord) => void;
  onBranch: (node: ConceptNodeRecord) => void;
  onSplit: (node: ConceptNodeRecord) => void;
  onToggleMastered: (node: ConceptNodeRecord) => void;
}

export type ConceptFlowNode = Node<ConceptFlowNodeData, "concept">;

export function ConceptNode({ data, selected }: NodeProps<ConceptFlowNode>) {
  const {
    record,
    isBusy,
    isContextAncestor,
    isSelectedNode,
    messageCount,
    direction,
    onExpand,
    onBranch,
    onSplit,
    onToggleMastered,
  } = data;

  const isGhost = record.status === "ghost";
  const isMastered = record.status === "mastered";
  const hasError = Boolean(record.lastError);
  const isStale = Boolean(record.isStale);

  const targetPos = direction === "LR" ? Position.Left : Position.Top;
  const sourcePos = direction === "LR" ? Position.Right : Position.Bottom;

  const borderClass = isSelectedNode || selected
    ? "border-indigo-400 ring-2 ring-indigo-500/40 bg-[#151d2e]"
    : hasError
      ? "border-rose-500/70 bg-[#1c131a] hover:border-rose-400"
      : isGhost
        ? "border-dashed border-amber-400/55 bg-[#161822]/90 hover:border-amber-300"
        : isMastered
          ? "border-emerald-500/60 bg-[#0f1c1b] hover:border-emerald-400"
          : isContextAncestor
            ? "border-sky-400/70 bg-[#121a2a]"
            : "border-slate-700/80 bg-[#121824] hover:border-slate-500";

  return (
    <div
      className={`group relative w-[276px] rounded-xl border px-3.5 py-3 shadow-lg transition-all ${borderClass}`}
    >
      <Handle
        type="target"
        position={targetPos}
        className="!h-2.5 !w-2.5 !border-2 !border-[#0b0f17] !bg-slate-400"
      />

      {isBusy && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-1.5 rounded-xl bg-slate-950/80 backdrop-blur-[2px]">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-400" />
          <span className="text-xs font-medium text-indigo-200">
            Agent thinking...
          </span>
        </div>
      )}

      <div className="mb-1.5 flex items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {isGhost ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
              <Sparkles className="h-2.5 w-2.5" />
              Unexplored
            </span>
          ) : isMastered ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              <CheckCircle2 className="h-2.5 w-2.5" />
              Mastered
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-300">
              Learning
            </span>
          )}
          {hasError && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
              <AlertTriangle className="h-2.5 w-2.5" />
              Error
            </span>
          )}
          {isStale && (
            <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
              Upstream Changed
            </span>
          )}
          {record.nodeKind === "summary" && (
            <span className="rounded-full bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-medium text-purple-300">
              Summary
            </span>
          )}
          {isContextAncestor && !isSelectedNode && (
            <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
              Ancestor
            </span>
          )}
        </div>

        <span className="shrink-0 truncate text-[10px] font-mono text-slate-400">
          {record.runner}
          {messageCount > 0 ? ` · Q&A ${messageCount}` : ""}
        </span>
      </div>

      <div className="mb-1 line-clamp-1 text-sm font-semibold text-slate-100">
        {record.title}
      </div>

      <p className="line-clamp-2 min-h-[2.2rem] text-xs leading-relaxed text-slate-400">
        {hasError
          ? `Error: ${record.lastError}`
          : record.summary || record.question || "Click to open concept note."}
      </p>

      {isGhost ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onExpand(record);
          }}
          className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500/20 px-2.5 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/35"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {hasError ? "Retry" : "Explore & Learn"}
        </button>
      ) : (
        <div className="mt-2 flex items-center justify-between gap-1 opacity-80 transition group-hover:opacity-100">
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Branch derived concept"
              onClick={(e) => {
                e.stopPropagation();
                onBranch(record);
              }}
              className="inline-flex items-center gap-1 rounded-md bg-slate-800/90 px-2 py-1 text-[11px] text-slate-300 hover:bg-indigo-600 hover:text-white"
            >
              <GitBranch className="h-3 w-3" />
              Branch
            </button>
            <button
              type="button"
              title="Split into subconcepts"
              onClick={(e) => {
                e.stopPropagation();
                onSplit(record);
              }}
              className="inline-flex items-center gap-1 rounded-md bg-slate-800/90 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700 hover:text-white"
            >
              <Scissors className="h-3 w-3" />
              Split
            </button>
          </div>
          <button
            type="button"
            title={isMastered ? "Mark as Learning" : "Mark as Mastered"}
            onClick={(e) => {
              e.stopPropagation();
              onToggleMastered(record);
            }}
            className={`rounded-md px-1.5 py-1 text-[11px] transition ${
              isMastered
                ? "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                : "bg-slate-800/90 text-slate-400 hover:bg-emerald-600/80 hover:text-white"
            }`}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <Handle
        type="source"
        position={sourcePos}
        className="!h-2.5 !w-2.5 !border-2 !border-[#0b0f17] !bg-indigo-400"
      />
    </div>
  );
}
