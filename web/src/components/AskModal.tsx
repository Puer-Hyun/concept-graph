import { useState, type FormEvent } from "react";
import { GitBranch, Loader2, Sparkles, X } from "lucide-react";
import type { ConceptNodeRecord, EdgeRelation, RunnerId } from "@shared/types";

interface AskModalProps {
  open: boolean;
  parentNode: ConceptNodeRecord | null;
  runner: RunnerId;
  model?: string;
  effort?: string;
  initialQuestion?: string;
  initialTitle?: string;
  onClose: () => void;
  onSubmit: (payload: {
    title: string;
    question: string;
    relation: EdgeRelation;
    mode: "ask" | "ghost";
  }) => Promise<void>;
}

export function AskModal({
  open,
  parentNode,
  runner,
  model,
  effort,
  initialQuestion = "",
  initialTitle = "",
  onClose,
  onSubmit,
}: AskModalProps) {
  const [title, setTitle] = useState(initialTitle);
  const [question, setQuestion] = useState(initialQuestion);
  const [relation, setRelation] = useState<EdgeRelation>("branches");
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent, mode: "ask" | "ghost") => {
    e.preventDefault();
    if (!title.trim() && !question.trim()) return;
    setSubmitting(true);
    try {
      await onSubmit({
        title: title.trim(),
        question: question.trim() || `Explain ${title.trim()}.`,
        relation,
        mode,
      });
      setTitle("");
      setQuestion("");
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <form
        onSubmit={(e) => handleSubmit(e, "ask")}
        className="w-full max-w-lg rounded-2xl border border-slate-700 bg-[#0f1624] p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {parentNode ? (
              <GitBranch className="h-4 w-4 text-indigo-400" />
            ) : (
              <Sparkles className="h-4 w-4 text-indigo-400" />
            )}
            <h2 className="text-sm font-bold text-white">
              {parentNode
                ? `Branch from "${parentNode.title}"`
                : "Ask New Root Concept"}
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

        {parentNode && (
          <div className="mb-3 rounded-lg border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
            Inherits only this node&apos;s upstream ancestor path and automatically suggests derived Ghost concepts.
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Concept Title (optional)
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. HTTP/2 Multiplexing (auto-titled if blank)"
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Question
            </label>
            <textarea
              rows={3}
              autoFocus
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about a concept or follow-up question..."
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
          </div>

          {parentNode && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Edge Relation
              </label>
              <select
                value={relation}
                onChange={(e) => setRelation(e.target.value as EdgeRelation)}
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 outline-none focus:border-indigo-500"
              >
                <option value="branches">branches (derived concept)</option>
                <option value="explains">explains (deep dive)</option>
                <option value="prerequisite">prerequisite (foundation)</option>
                <option value="compares">compares (contrast)</option>
              </select>
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={submitting || (!title.trim() && !question.trim())}
            onClick={(e) => handleSubmit(e, "ghost")}
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-40"
          >
            Add Ghost Card Only
          </button>

          <button
            type="submit"
            disabled={submitting || (!title.trim() && !question.trim())}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Running {runner}
                {model ? ` · ${model}` : ""}
                {effort ? ` (${effort})` : ""}...
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                Ask with {runner}
                {model ? ` · ${model}` : ""}
                {effort ? ` (${effort})` : ""}
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
