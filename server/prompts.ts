import type { ConceptNodeRecord, NodeMessageRecord } from "../shared/types.js";

export interface CompiledAncestor {
  node: ConceptNodeRecord;
  effectiveMode: "summary" | "full";
}

export function buildLearnSystemPrompt(): string {
  return `You are a senior technical mentor helping the user build a deep, structured concept map.
Explain the target concept clearly using concise, well-structured Markdown.
Respond in the same language as the user's question (e.g., English for English questions, Korean for Korean questions).

Rules:
1. Stay focused on this specific concept: core mechanics, intuition, and concrete examples.
2. Do not cram unrelated side topics into this single node; instead, propose 2-5 high-value derived concepts to explore next in the metadata block below.
3. At the **very end** of your response, append a fenced code block in this exact JSON format (valid JSON, no trailing commas):

\`\`\`concept-graph-meta
{
  "title": "Short concept title (2-5 words)",
  "summary": "1-2 sentence key takeaway",
  "subconcepts": [
    {
      "title": "Derived concept name",
      "question": "Specific follow-up question to ask when exploring this concept",
      "relation": "branches",
      "summary": "One-line preview"
    }
  ]
}
\`\`\`

Allowed relation values: "branches", "explains", "prerequisite", "compares"`;
}

export function formatAncestorEntry(
  item: CompiledAncestor,
  idx: number
): { text: string; excerpt: string; truncated: boolean } {
  const { node, effectiveMode } = item;
  const maxChars = effectiveMode === "full" ? 2500 : 500;
  const rawBody =
    effectiveMode === "full"
      ? node.content || node.summary
      : node.summary || node.content;
  const trimmed = rawBody.trim();
  const truncated = trimmed.length > maxChars;
  const excerpt = truncated ? `${trimmed.slice(0, maxChars)}…` : trimmed;

  const modeTag = effectiveMode === "full" ? "full" : "summary";
  const text = `[Ancestor ${idx + 1} · ${modeTag}] ${node.title}\nQuestion: ${
    node.question || "(none)"
  }\nCore: ${excerpt || "(empty)"}`;

  return { text, excerpt: excerpt || "(empty)", truncated };
}

export function formatAncestorContext(ancestors: CompiledAncestor[]): string {
  if (ancestors.length === 0) return "";
  return ancestors
    .map((a, idx) => formatAncestorEntry(a, idx).text)
    .join("\n\n---\n\n");
}

export function buildExpandPrompt(
  node: ConceptNodeRecord,
  ancestors: CompiledAncestor[]
): string {
  const ctx = formatAncestorContext(ancestors);
  const parts: string[] = [];
  if (ctx) {
    parts.push(
      `Upstream learning path context (excluded edges and sibling branches omitted):\n\n${ctx}`
    );
  }
  parts.push(
    `Target concept to study now: "${node.title}"\nQuestion: ${
      node.question ||
      `Explain the core principles and practical examples of ${node.title}.`
    }`
  );
  return parts.join("\n\n===\n\n");
}

export function buildFollowUpPrompt(
  node: ConceptNodeRecord,
  ancestors: CompiledAncestor[],
  messages: NodeMessageRecord[],
  userMessage: string
): { prompt: string; truncatedCurrentContent: boolean; messageCount: number } {
  const ctx = formatAncestorContext(ancestors);
  const parts: string[] = [];
  if (ctx) {
    parts.push(`Upstream context:\n${ctx}`);
  }

  const rawContent = (node.content || node.summary || "").trim();
  const truncatedCurrentContent = rawContent.length > 2500;
  const currentBody = truncatedCurrentContent
    ? `${rawContent.slice(0, 2500)}…`
    : rawContent || "(empty)";

  parts.push(`Current concept card: ${node.title}\nCurrent note:\n${currentBody}`);

  const recentMessages = messages.slice(-8);
  if (recentMessages.length > 0) {
    const history = recentMessages
      .map((m) => `${m.role === "user" ? "Q" : "A"}: ${m.content}`)
      .join("\n\n");
    parts.push(`Previous Q&A:\n${history}`);
  }
  parts.push(
    `Follow-up question: ${userMessage}\n\n(If this opens new concepts worth branching, suggest up to 3 in concept-graph-meta.subconcepts; otherwise leave subconcepts as [].) Respond in the same language as the question.`
  );
  return {
    prompt: parts.join("\n\n===\n\n"),
    truncatedCurrentContent,
    messageCount: recentMessages.length,
  };
}

export function buildSplitSystemPrompt(): string {
  return `You decompose a dense study note into clean, atomic concept cards.
Analyze the concept node and its Q&A thread, and split it into 2-6 self-contained child concept cards.
Keep the language consistent with the source note. Output a single JSON code block:

\`\`\`json
{
  "parentSummary": "1-2 sentence summary of the parent node",
  "items": [
    {
      "title": "Child concept title",
      "summary": "One-line takeaway",
      "content": "Self-contained Markdown explanation",
      "question": "Good follow-up question for this child",
      "relation": "splits"
    }
  ]
}
\`\`\``;
}

export function buildSplitPrompt(
  node: ConceptNodeRecord,
  messages: NodeMessageRecord[]
): string {
  const msgText =
    messages.length > 0
      ? messages.map((m) => `[${m.role}] ${m.content}`).join("\n\n")
      : "(no follow-up Q&A)";
  return `Node title to split: ${node.title}
Question: ${node.question || "(none)"}

Content:
${node.content || "(empty)"}

Follow-up Q&A:
${msgText}`;
}

export function buildMergeSystemPrompt(): string {
  return `You synthesize multiple studied concepts into one unified summary and comparison card.
Highlight shared principles, key differences, and the big picture using Markdown tables and clear structure.
Respond in the same language as the input nodes, and include a trailing \`\`\`concept-graph-meta\`\`\` block with title, summary, and optional subconcepts.`;
}

export function buildMergePrompt(nodes: ConceptNodeRecord[]): string {
  const blocks = nodes.map(
    (n, i) =>
      `[Concept ${i + 1}] ${n.title}\nSummary: ${n.summary || "(none)"}\nContent:\n${
        n.content.slice(0, 1800) || "(unexplored)"
      }`
  );
  return `Synthesize the following ${nodes.length} concept nodes into one unified summary/comparison node:\n\n${blocks.join(
    "\n\n---\n\n"
  )}`;
}
