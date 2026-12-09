import {
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  GitBranch,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Scissors,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  ConceptNodeRecord,
  ContextPreviewResult,
  NodeMessageRecord,
  NodeStatus,
  RunnerId,
} from "@shared/types";
import { api } from "../api";

const DRAWER_WIDTH_KEY = "concept-graph:drawer-width";
const DEFAULT_DRAWER_WIDTH = 520;
const MIN_DRAWER_WIDTH = 320;
const MAX_DRAWER_WIDTH = 960;

function clampDrawerWidth(width: number): number {
  return Math.max(MIN_DRAWER_WIDTH, Math.min(MAX_DRAWER_WIDTH, Math.round(width)));
}

function loadDrawerWidth(): number {
  try {
    const raw = localStorage.getItem(DRAWER_WIDTH_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        return clampDrawerWidth(parsed);
      }
    }
  } catch {
    // ignore storage access issues
  }
  return DEFAULT_DRAWER_WIDTH;
}

const markdownComponents = {
  table: ({ children, ...props }: ComponentPropsWithoutRef<"table">) => (
    <div className="my-3 w-full overflow-x-auto">
      <table {...props}>{children}</table>
    </div>
  ),
};

interface NodeDrawerProps {
  node: ConceptNodeRecord | null;
  ancestors: ConceptNodeRecord[];
  contextSyncKey: string;
  messages: NodeMessageRecord[];
  isBusy: boolean;
  runner: RunnerId;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onUpdateNode: (
    nodeId: string,
    patch: Partial<{ title: string; status: NodeStatus; question: string }>
  ) => Promise<void>;
  onExpand: (node: ConceptNodeRecord) => Promise<void>;
  onSplit: (node: ConceptNodeRecord) => Promise<void>;
  onOpenBranchModal: (node: ConceptNodeRecord, prefill?: string) => void;
  onAddEmptyGhost: (node: ConceptNodeRecord) => Promise<void>;
  onDelete: (node: ConceptNodeRecord) => Promise<void>;
  onSendChat: (nodeId: string, message: string) => Promise<void>;
}

export function NodeDrawer({
  node,
  ancestors,
  contextSyncKey,
  messages,
  isBusy,
  runner,
  onClose,
  onSelectNode,
  onUpdateNode,
  onExpand,
  onSplit,
  onOpenBranchModal,
  onAddEmptyGhost,
  onDelete,
  onSendChat,
}: NodeDrawerProps) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [selectedSnippet, setSelectedSnippet] = useState("");
  const [contextPreview, setContextPreview] =
    useState<ContextPreviewResult | null>(null);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [viewTab, setViewTab] = useState<"current" | "previous">("current");
  const [isExpanded, setIsExpanded] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState<number>(loadDrawerWidth);
  const [isResizing, setIsResizing] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    setTitleDraft(node?.title ?? "");
    setEditingTitle(false);
    setSelectedSnippet("");
    setViewTab("current");
    if (!node) setIsExpanded(false);
  }, [node?.id, node?.title]);

  useEffect(() => {
    if (!node) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape" && isExpanded) {
        setIsExpanded(false);
        return;
      }
      if (
        (e.key === "f" || e.key === "F") &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable ||
            Boolean(target.closest('[contenteditable="true"]')))
        ) {
          return;
        }
        e.preventDefault();
        setIsExpanded((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [node, isExpanded]);

  useEffect(() => {
    if (!node) {
      setContextPreview(null);
      return;
    }
    let cancelled = false;
    api
      .getContextPreview(node.id, chatInput.trim() || undefined)
      .then((res) => {
        if (!cancelled) setContextPreview(res);
      })
      .catch(() => {
        if (!cancelled) setContextPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    node?.id,
    node?.contentVersion,
    node?.updatedAt,
    contextSyncKey,
    ancestors.length,
    messages.length,
    chatInput,
  ]);

  if (!node) return null;

  const handleMouseUp = () => {
    const sel = window.getSelection()?.toString().trim() ?? "";
    if (sel.length >= 2 && sel.length <= 80) {
      setSelectedSnippet(sel);
    } else {
      setSelectedSnippet("");
    }
  };

  const handleTitleSave = async () => {
    setEditingTitle(false);
    if (titleDraft.trim() && titleDraft.trim() !== node.title) {
      await onUpdateNode(node.id, { title: titleDraft.trim() });
    }
  };

  const handleChatSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const msg = chatInput.trim();
    if (!msg || isBusy) return;
    setChatInput("");
    await onSendChat(node.id, msg);
  };

  const statuses: Array<{ value: NodeStatus; label: string }> = [
    { value: "ghost", label: "Unexplored" },
    { value: "learning", label: "Learning" },
    { value: "mastered", label: "Mastered" },
  ];

  const hasPrevious = Boolean(node.previousContent && node.previousContent.trim());

  const handleResizeMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (isExpanded) return;
    e.preventDefault();
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startWidth = drawerWidth;
    let latestWidth = startWidth;
    setIsResizing(true);

    const onMouseMove = (ev: MouseEvent) => {
      latestWidth = clampDrawerWidth(startWidth + (startX - ev.clientX));
      setDrawerWidth(latestWidth);
    };

    const stopResize = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", stopResize);
      dragCleanupRef.current = null;
      setIsResizing(false);
      try {
        localStorage.setItem(DRAWER_WIDTH_KEY, String(latestWidth));
      } catch {
        // ignore storage errors
      }
    };

    dragCleanupRef.current = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", stopResize);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", stopResize);
  };

  const handleResizeReset = () => {
    setDrawerWidth(DEFAULT_DRAWER_WIDTH);
    try {
      localStorage.setItem(DRAWER_WIDTH_KEY, String(DEFAULT_DRAWER_WIDTH));
    } catch {
      // ignore storage errors
    }
  };

  return (
    <aside
      style={
        isExpanded
          ? undefined
          : {
              width: `${drawerWidth}px`,
              maxWidth: "min(75vw, calc(100% - 120px))",
              minWidth: `${MIN_DRAWER_WIDTH}px`,
            }
      }
      className={
        isExpanded
          ? "absolute inset-0 z-30 flex h-full w-full flex-col overflow-hidden bg-[#0d131f]"
          : "relative z-20 flex h-full shrink-0 flex-col overflow-hidden border-l border-slate-800 bg-[#0d131f]"
      }
    >
      {!isExpanded && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize side drawer"
          title="Drag to resize · Double-click to reset width"
          onMouseDown={handleResizeMouseDown}
          onDoubleClick={handleResizeReset}
          className={`absolute top-0 bottom-0 left-0 z-30 w-1.5 cursor-col-resize transition-colors ${
            isResizing
              ? "bg-indigo-500/70"
              : "bg-transparent hover:bg-indigo-400/40"
          }`}
        />
      )}

      {/* Header: Ancestor Breadcrumb + Expand/Restore + Close */}
      <div className="shrink-0 border-b border-slate-800/90 px-4 py-3">
        <div className={isExpanded ? "mx-auto w-full max-w-4xl" : ""}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-400">
              {ancestors.length === 0 ? (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                  Root Concept
                </span>
              ) : (
                ancestors.map((anc, i) => (
                  <span key={anc.id} className="inline-flex items-center gap-1">
                    {i > 0 && <ChevronRight className="h-3 w-3 text-slate-600" />}
                    <button
                      type="button"
                      onClick={() => onSelectNode(anc.id)}
                      className="max-w-[160px] truncate rounded bg-slate-800/90 px-1.5 py-0.5 text-sky-300 hover:bg-slate-700"
                    >
                      {anc.title}
                    </button>
                  </span>
                ))
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setIsExpanded((v) => !v)}
                title={
                  isExpanded
                    ? "Restore side drawer (F or Esc)"
                    : "Expand to full screen (F)"
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700 hover:text-white"
              >
                {isExpanded ? (
                  <>
                    <Minimize2 className="h-3 w-3" />
                    Restore
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3 w-3" />
                    Expand
                  </>
                )}
                <kbd className="ml-0.5 rounded bg-slate-900/80 px-1 text-[10px] text-slate-400">
                  F
                </kbd>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsExpanded(false);
                  onClose();
                }}
                title="Close"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

        {/* Title */}
        {editingTitle ? (
          <input
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={handleTitleSave}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                handleTitleSave();
              }
            }}
            className="w-full rounded-lg border border-indigo-500 bg-slate-900 px-2.5 py-1 text-base font-bold text-white outline-none"
          />
        ) : (
          <h2
            onClick={() => setEditingTitle(true)}
            title="Click to edit title"
            className="cursor-pointer text-base font-bold text-white hover:text-indigo-200"
          >
            {node.title}
          </h2>
        )}

        {/* Status Toggle + Runner Tag */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5">
            {statuses.map((s) => (
              <button
                key={s.value}
                type="button"
                onClick={() => onUpdateNode(node.id, { status: s.value })}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  node.status === s.value
                    ? s.value === "mastered"
                      ? "bg-emerald-600 text-white"
                      : s.value === "ghost"
                        ? "bg-amber-500/80 text-slate-950"
                        : "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <span className="rounded-md border border-slate-800 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-400">
            runner: {node.runner}
          </span>
        </div>

        {/* Action Toolbar */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {node.status === "ghost" ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onExpand(node)}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {isBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {node.lastError ? "Retry" : "Explore & Learn"}
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onExpand(node)}
              title="Regenerate explanation using current upstream context"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <RefreshCw className="h-3 w-3" />
              Regenerate
            </button>
          )}

          <button
            type="button"
            onClick={() => onOpenBranchModal(node)}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25"
          >
            <GitBranch className="h-3.5 w-3.5" />
            Branch
          </button>

          <button
            type="button"
            disabled={isBusy || (!node.content && messages.length === 0)}
            onClick={() => onSplit(node)}
            title="Decompose this node into child concept cards"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            <Scissors className="h-3.5 w-3.5" />
            Split
          </button>

          <button
            type="button"
            onClick={() => onAddEmptyGhost(node)}
            title="Attach an unexplored Ghost node for later"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
          >
            <Plus className="h-3.5 w-3.5" />
            Ghost
          </button>

          <button
            type="button"
            onClick={() => onDelete(node)}
            title="Delete node"
            className="ml-auto rounded-lg p-1.5 text-slate-500 hover:bg-red-500/15 hover:text-red-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
        </div>
      </div>

      {/* Scrollable Body */}
      <div
        ref={contentRef}
        onMouseUp={handleMouseUp}
        className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4"
      >
        <div
          className={`min-w-0 space-y-3.5 ${
            isExpanded ? "mx-auto w-full max-w-4xl" : ""
          }`}
        >
        {selectedSnippet && (
          <div className="sticky top-0 z-10 flex items-center justify-between gap-2 rounded-xl border border-indigo-400/50 bg-indigo-950/95 px-3 py-2 shadow-lg backdrop-blur">
            <span className="truncate text-xs text-indigo-100">
              Selected: <strong>&ldquo;{selectedSnippet}&rdquo;</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                const snippet = selectedSnippet;
                setSelectedSnippet("");
                onOpenBranchModal(node, snippet);
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-400"
            >
              <GitBranch className="h-3 w-3" />
              Branch from selection
            </button>
          </div>
        )}

        {/* Error Banner (kept separate from study content for clean retry) */}
        {node.lastError && (
          <div className="flex items-start justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div>
                <div className="font-semibold">Runner Error</div>
                <p className="mt-0.5 text-[11px] text-rose-200/90">
                  {node.lastError}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                const lastMsg = messages[messages.length - 1];
                if (lastMsg && lastMsg.role === "user") {
                  onSendChat(node.id, lastMsg.content);
                } else if (
                  node.lastError.toLowerCase().includes("split") ||
                  node.lastError.toLowerCase().includes("concept json")
                ) {
                  onSplit(node);
                } else {
                  onExpand(node);
                }
              }}
              className="shrink-0 rounded-lg bg-rose-500/25 px-2.5 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/40 disabled:opacity-40"
            >
              Retry
            </button>
          </div>
        )}

        {/* Stale Banner */}
        {node.isStale && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <span>Upstream concept context has changed.</span>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onExpand(node)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-500/25 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/40 disabled:opacity-40"
            >
              <RefreshCw className="h-3 w-3" />
              Regenerate with latest context
            </button>
          </div>
        )}

        {/* Will-send Context Preview */}
        {contextPreview && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60">
            <button
              type="button"
              onClick={() => setPreviewExpanded((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-2 text-[11px] text-slate-300 hover:bg-slate-800/50"
            >
              <span className="inline-flex items-center gap-1.5">
                <Eye className="h-3.5 w-3.5 text-sky-400" />
                Will send:{" "}
                <strong>{contextPreview.ancestorCount}</strong> ancestors ·{" "}
                <strong>{contextPreview.messageCount}</strong> messages ·{" "}
                <strong>~{contextPreview.estimatedTokens} tok</strong>
              </span>
              {previewExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
              )}
            </button>

            {previewExpanded && (
              <div className="space-y-2 border-t border-slate-800 px-3 py-2.5 text-[11px]">
                {contextPreview.items.length === 0 ? (
                  <p className="text-slate-400">
                    No upstream ancestors included — only this card&apos;s question will be sent. (Click a wire on the canvas to adjust context mode.)
                  </p>
                ) : (
                  contextPreview.items.map((item) => (
                    <div
                      key={item.nodeId}
                      className="rounded-lg border border-slate-800 bg-slate-950/70 p-2"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectNode(item.nodeId)}
                          className="font-semibold text-sky-300 hover:underline"
                        >
                          {item.title}
                        </button>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                          {item.mode === "full" ? "Full Content" : "Summary"}
                          {item.truncated ? " · truncated" : ""}
                        </span>
                      </div>
                      <p className="line-clamp-2 text-[10px] text-slate-400">
                        {item.excerpt}
                      </p>
                    </div>
                  ))
                )}
                {contextPreview.truncatedCurrentContent && (
                  <p className="text-[10px] text-amber-300/90">
                    * Current card note is truncated to the first 2,500 chars for follow-up chat.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {node.question && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Question
            </div>
            <p className="text-xs leading-relaxed text-slate-200">
              {node.question}
            </p>
          </div>
        )}

        {/* Current vs Previous Answer Comparison Toggle */}
        {hasPrevious && (
          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setViewTab("current")}
              className={`rounded-md px-2.5 py-1 font-medium ${
                viewTab === "current"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Current Answer
            </button>
            <button
              type="button"
              onClick={() => setViewTab("previous")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                viewTab === "previous"
                  ? "bg-slate-700 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <History className="h-3 w-3" />
              Compare Previous
            </button>
          </div>
        )}

        {node.content ? (
          <div className="cg-markdown">
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkCjkFriendly]}
              components={markdownComponents}
            >
              {viewTab === "previous" && hasPrevious
                ? node.previousContent
                : node.content}
            </ReactMarkdown>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-amber-500/35 bg-amber-500/5 p-4 text-center">
            <p className="mb-2 text-xs text-amber-200/90">
              Unexplored Ghost concept. Expand it to generate a note.
            </p>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onExpand(node)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Explore with {runner}
            </button>
          </div>
        )}

        {/* Follow-up Messages */}
        {messages.length > 0 && (
          <div className="space-y-2.5 border-t border-slate-800 pt-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-400">
                Follow-up Q&A ({messages.length})
              </span>
              {messages.length >= 2 && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onSplit(node)}
                  className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200"
                >
                  <Scissors className="h-3 w-3" />
                  Split Q&A into child nodes
                </button>
              )}
            </div>

            {messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-xl px-3 py-2.5 text-xs ${
                  m.role === "user"
                    ? "ml-6 border border-indigo-500/30 bg-indigo-500/15 text-indigo-100"
                    : "mr-2 border border-slate-800 bg-slate-900/90 text-slate-200"
                }`}
              >
                <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
                  <span>{m.role === "user" ? "You" : m.runner}</span>
                </div>
                {m.role === "assistant" ? (
                  <div className="cg-markdown">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm, remarkCjkFriendly]}
                      components={markdownComponents}
                    >
                      {m.content}
                    </ReactMarkdown>
                  </div>
                ) : (
                  <p className="whitespace-pre-wrap">{m.content}</p>
                )}
              </div>
            ))}
          </div>
        )}

        {isBusy && (
          <div className="flex items-center gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2.5 text-xs text-indigo-200">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{runner} is explaining this concept and proposing branches...</span>
          </div>
        )}
        </div>
      </div>

      {/* Footer: Follow-up Chat Input */}
      <form
        onSubmit={handleChatSubmit}
        className="shrink-0 border-t border-slate-800 bg-[#0b101b] p-3"
      >
        <div className={isExpanded ? "mx-auto w-full max-w-4xl" : ""}>
          <div className="mb-1.5 flex items-center justify-between text-[10px] text-slate-500">
            <span>
              Follow up inside this card ({runner} · uses previewed context)
            </span>
            {node.status !== "mastered" && (
              <button
                type="button"
                onClick={() => onUpdateNode(node.id, { status: "mastered" })}
                className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300"
              >
                <CheckCircle2 className="h-3 w-3" />
                Mark Mastered
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Ask a follow-up question on this concept..."
              className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={isBusy || !chatInput.trim()}
              className="inline-flex items-center justify-center rounded-xl bg-indigo-600 px-3 py-2 text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </form>
    </aside>
  );
}
