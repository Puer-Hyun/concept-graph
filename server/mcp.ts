import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { openDatabase } from "./db.js";
import { GraphService } from "./graph-service.js";
import type {
  EdgeContextMode,
  EdgeRelation,
  NodeKind,
  NodeStatus,
  SubconceptSuggestion,
} from "../shared/types.js";

const SERVER_URL = (
  process.env.CONCEPT_GRAPH_URL || "http://127.0.0.1:4310"
).replace(/\/+$/, "");

let localService: GraphService | null = null;
function getLocalService(): GraphService {
  if (!localService) {
    const db = openDatabase();
    localService = new GraphService(db);
  }
  return localService;
}

class HttpStatusError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "HttpStatusError";
  }
}

function isLoopbackServerUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

function isDefiniteConnectionRefused(err: unknown): boolean {
  if (err instanceof HttpStatusError) return false;
  const e = err as {
    code?: string;
    cause?: { code?: string; errors?: Array<{ code?: string }> };
  };
  const code = e?.cause?.code || e?.code;
  if (code === "ECONNREFUSED" || code === "ENOTFOUND") return true;
  if (Array.isArray(e?.cause?.errors)) {
    return e.cause.errors.some(
      (sub) => sub?.code === "ECONNREFUSED" || sub?.code === "ENOTFOUND"
    );
  }
  return false;
}

/**
 * Tries the running ConceptGraph HTTP server first so open browser canvases
 * update live via WebSocket. Falls back to direct local SQLite ONLY when the
 * loopback server is definitely not running (ECONNREFUSED). Ambiguous
 * timeouts, mid-flight drops, or HTTP error responses NEVER fall back to
 * local SQLite writes.
 */
async function callBridge<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  apiPath: string,
  body: unknown,
  fallback: () => T
): Promise<T> {
  const timeoutMs = Number(process.env.CONCEPT_GRAPH_BRIDGE_TIMEOUT_MS || 15_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${SERVER_URL}${apiPath}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new HttpStatusError(res.status, `HTTP ${res.status}: ${text}`);
    }
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      return (await res.json()) as T;
    }
    return (await res.text()) as unknown as T;
  } catch (err) {
    const definiteRefused =
      isDefiniteConnectionRefused(err) && isLoopbackServerUrl(SERVER_URL);
    if (definiteRefused) {
      return fallback();
    }
    if ((err as Error)?.name === "AbortError") {
      throw new Error(
        `ConceptGraph HTTP bridge timed out after ${timeoutMs}ms (${method} ${apiPath}); aborted without local SQLite retry to avoid duplicate writes.`
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function asText(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

const RelationEnum = z.enum([
  "branches",
  "explains",
  "prerequisite",
  "compares",
  "merges",
  "splits",
]);
const ContextModeEnum = z.enum(["summary", "full", "exclude"]);
const StatusEnum = z.enum(["ghost", "learning", "mastered"]);
const KindEnum = z.enum(["concept", "question", "summary", "note"]);

const SubconceptSchema = z.object({
  title: z.string().min(1),
  question: z.string().optional(),
  relation: RelationEnum.optional(),
  summary: z.string().optional(),
});

export async function startMcpServer(): Promise<void> {
  const server = new McpServer({
    name: "concept-graph",
    version: "0.2.0",
  });

  server.tool(
    "list_graphs",
    "List all concept learning maps stored in ConceptGraph.",
    {},
    async () => {
      const result = await callBridge("GET", "/api/graphs", undefined, () => ({
        graphs: getLocalService().listGraphs(),
      }));
      return asText(result);
    }
  );

  server.tool(
    "create_graph",
    "Create a new concept learning map (graph).",
    {
      title: z.string().min(1).describe("Title of the study map"),
      description: z.string().optional().describe("Optional goal or description"),
    },
    async ({ title, description }) => {
      const result = await callBridge(
        "POST",
        "/api/graphs",
        { title, description },
        () => ({ graph: getLocalService().createGraph(title, description) })
      );
      return asText(result);
    }
  );

  server.tool(
    "get_graph",
    "Get all nodes, edges, and messages in a concept graph.",
    {
      graphId: z.string().min(1),
    },
    async ({ graphId }) => {
      const result = await callBridge(
        "GET",
        `/api/graphs/${encodeURIComponent(graphId)}`,
        undefined,
        () => {
          const snap = getLocalService().getGraphSnapshot(graphId);
          if (!snap) throw new Error(`Graph not found: ${graphId}`);
          return snap;
        }
      );
      return asText(result);
    }
  );

  server.tool(
    "get_node_context",
    "Inspect a node along with its upstream ancestor chain (clean context without sibling noise), direct children, and follow-up messages.",
    {
      nodeId: z.string().min(1),
    },
    async ({ nodeId }) => {
      const result = await callBridge(
        "GET",
        `/api/nodes/${encodeURIComponent(nodeId)}/context`,
        undefined,
        () => {
          const ctx = getLocalService().getNodeContext(nodeId);
          if (!ctx) throw new Error(`Node not found: ${nodeId}`);
          return ctx;
        }
      );
      return asText(result);
    }
  );

  server.tool(
    "preview_node_context",
    "Preview the exact compiled ancestor context, excerpts, and estimated tokens that will be sent when expanding or chatting in a node.",
    {
      nodeId: z.string().min(1),
    },
    async ({ nodeId }) => {
      const result = await callBridge(
        "GET",
        `/api/nodes/${encodeURIComponent(nodeId)}/context-preview`,
        undefined,
        () => {
          const compiled = getLocalService().compileNodeContext(nodeId, {
            mode: "preview",
          });
          if (!compiled) throw new Error(`Node not found: ${nodeId}`);
          return compiled.preview;
        }
      );
      return asText(result);
    }
  );

  server.tool(
    "create_node",
    "Create a concept node in a graph, optionally linking to parent nodes and spawning unexplored ghost subconcepts.",
    {
      graphId: z.string().min(1),
      title: z.string().min(1),
      question: z.string().optional(),
      summary: z.string().optional(),
      content: z.string().optional().describe("Markdown explanation body"),
      status: StatusEnum.optional(),
      nodeKind: KindEnum.optional(),
      runner: z.string().optional().describe("Agent/runner label e.g. claude, pi, codex, agy"),
      tags: z.array(z.string()).optional(),
      parentIds: z.array(z.string()).optional(),
      relation: RelationEnum.optional(),
      edgeLabel: z.string().optional(),
      subconcepts: z.array(SubconceptSchema).optional(),
    },
    async (args) => {
      const payload = {
        title: args.title,
        question: args.question,
        summary: args.summary,
        content: args.content,
        status: args.status as NodeStatus | undefined,
        nodeKind: args.nodeKind as NodeKind | undefined,
        runner: args.runner || "mcp-agent",
        tags: args.tags,
        parentIds: args.parentIds,
        relation: args.relation as EdgeRelation | undefined,
        edgeLabel: args.edgeLabel,
        subconcepts: args.subconcepts?.map((s) => ({
          title: s.title,
          question: s.question || `Explain ${s.title}.`,
          relation: (s.relation || "branches") as EdgeRelation,
          summary: s.summary,
        })) as SubconceptSuggestion[] | undefined,
      };
      const result = await callBridge(
        "POST",
        `/api/graphs/${encodeURIComponent(args.graphId)}/nodes`,
        payload,
        () =>
          getLocalService().createNode({
            graphId: args.graphId,
            ...payload,
          })
      );
      return asText(result);
    }
  );

  server.tool(
    "update_node",
    "Update an existing node's title, summary, markdown content, learning status, or tags.",
    {
      nodeId: z.string().min(1),
      title: z.string().optional(),
      question: z.string().optional(),
      summary: z.string().optional(),
      content: z.string().optional(),
      status: StatusEnum.optional(),
      tags: z.array(z.string()).optional(),
    },
    async ({ nodeId, ...patch }) => {
      const result = await callBridge(
        "PATCH",
        `/api/nodes/${encodeURIComponent(nodeId)}`,
        patch,
        () => {
          const updated = getLocalService().updateNode(nodeId, patch);
          if (!updated) throw new Error(`Node not found: ${nodeId}`);
          return { node: updated };
        }
      );
      return asText(result);
    }
  );

  server.tool(
    "branch_concepts",
    "Branch multiple derived concepts (B, C, D...) off a parent node (A) in one call.",
    {
      parentNodeId: z.string().min(1),
      concepts: z
        .array(
          z.object({
            title: z.string().min(1),
            question: z.string().optional(),
            summary: z.string().optional(),
            content: z.string().optional(),
            status: StatusEnum.optional(),
            relation: RelationEnum.optional(),
            edgeLabel: z.string().optional(),
            runner: z.string().optional(),
            tags: z.array(z.string()).optional(),
          })
        )
        .min(1),
    },
    async ({ parentNodeId, concepts }) => {
      const result = await callBridge(
        "POST",
        `/api/nodes/${encodeURIComponent(parentNodeId)}/branch`,
        { concepts },
        () => getLocalService().branchConcepts(parentNodeId, concepts)
      );
      return asText(result);
    }
  );

  server.tool(
    "split_node",
    "Decompose a dense or multi-topic node into clean child concept cards linked via 'splits' edges.",
    {
      nodeId: z.string().min(1),
      parentSummary: z.string().optional(),
      items: z
        .array(
          z.object({
            title: z.string().min(1),
            summary: z.string().optional(),
            content: z.string().optional(),
            question: z.string().optional(),
            relation: RelationEnum.optional(),
            tags: z.array(z.string()).optional(),
            subconcepts: z.array(SubconceptSchema).optional(),
          })
        )
        .min(1),
    },
    async ({ nodeId, parentSummary, items }) => {
      const normalized = items.map((i) => ({
        ...i,
        subconcepts: i.subconcepts?.map((s) => ({
          title: s.title,
          question: s.question || `Explain ${s.title}.`,
          relation: (s.relation || "branches") as EdgeRelation,
          summary: s.summary,
        })),
      }));
      const result = await callBridge(
        "POST",
        `/api/nodes/${encodeURIComponent(nodeId)}/split`,
        { items: normalized, parentSummary },
        () => getLocalService().splitNodeFromPlan(nodeId, normalized, parentSummary)
      );
      return asText(result);
    }
  );

  server.tool(
    "link_nodes",
    "Connect two existing nodes in the same graph with a typed relationship edge.",
    {
      graphId: z.string().min(1),
      sourceId: z.string().min(1),
      targetId: z.string().min(1),
      relation: RelationEnum.default("branches"),
      label: z.string().optional(),
      contextMode: ContextModeEnum.optional(),
    },
    async ({ graphId, sourceId, targetId, relation, label, contextMode }) => {
      const result = await callBridge(
        "POST",
        `/api/graphs/${encodeURIComponent(graphId)}/edges`,
        { sourceId, targetId, relation, label, contextMode },
        () => {
          const edge = getLocalService().linkNodes(
            graphId,
            sourceId,
            targetId,
            relation,
            label,
            contextMode as EdgeContextMode | undefined
          );
          if (!edge) throw new Error("Failed to link nodes");
          return { edge };
        }
      );
      return asText(result);
    }
  );

  server.tool(
    "unlink_nodes",
    "Remove a wire/edge while keeping both nodes on the canvas. Pass either edgeId, or graphId + sourceId + targetId.",
    {
      edgeId: z.string().optional(),
      graphId: z.string().optional(),
      sourceId: z.string().optional(),
      targetId: z.string().optional(),
    },
    async ({ edgeId, graphId, sourceId, targetId }) => {
      if (edgeId) {
        const result = await callBridge(
          "DELETE",
          `/api/edges/${encodeURIComponent(edgeId)}`,
          undefined,
          () => {
            const ok = getLocalService().deleteEdge(edgeId);
            if (!ok) throw new Error(`Edge not found: ${edgeId}`);
            return { ok: true };
          }
        );
        return asText(result);
      }
      if (!graphId || !sourceId || !targetId) {
        throw new Error("Provide edgeId or (graphId, sourceId, targetId)");
      }
      const qs = `sourceId=${encodeURIComponent(sourceId)}&targetId=${encodeURIComponent(targetId)}`;
      const result = await callBridge(
        "DELETE",
        `/api/graphs/${encodeURIComponent(graphId)}/edges?${qs}`,
        undefined,
        () => {
          const ok = getLocalService().unlinkNodes(graphId, sourceId, targetId);
          if (!ok) throw new Error("Edge not found");
          return { ok: true };
        }
      );
      return asText(result);
    }
  );

  server.tool(
    "set_edge_context_mode",
    "Control how an incoming edge contributes context to child prompts: 'summary' (default), 'full' (entire parent content), or 'exclude' (visual relation only).",
    {
      edgeId: z.string().min(1),
      contextMode: ContextModeEnum,
    },
    async ({ edgeId, contextMode }) => {
      const result = await callBridge(
        "PATCH",
        `/api/edges/${encodeURIComponent(edgeId)}`,
        { contextMode },
        () => {
          const edge = getLocalService().updateEdge(edgeId, {
            contextMode: contextMode as EdgeContextMode,
          });
          if (!edge) throw new Error(`Edge not found: ${edgeId}`);
          return { edge };
        }
      );
      return asText(result);
    }
  );

  server.tool(
    "delete_node",
    "Delete a node from a graph (optionally cascading orphan ghost children).",
    {
      nodeId: z.string().min(1),
      cascadeGhosts: z.boolean().optional(),
    },
    async ({ nodeId, cascadeGhosts }) => {
      const qs = cascadeGhosts ? "?cascadeGhosts=true" : "";
      const result = await callBridge(
        "DELETE",
        `/api/nodes/${encodeURIComponent(nodeId)}${qs}`,
        undefined,
        () => getLocalService().deleteNode(nodeId, { cascadeGhosts })
      );
      return asText(result);
    }
  );

  server.tool(
    "export_markdown",
    "Export an entire concept learning graph as structured Markdown with Mermaid diagram and Obsidian-style [[wikilinks]].",
    {
      graphId: z.string().min(1),
    },
    async ({ graphId }) => {
      const result = await callBridge(
        "GET",
        `/api/graphs/${encodeURIComponent(graphId)}/export?format=json`,
        undefined,
        () => ({ markdown: getLocalService().exportMarkdown(graphId) })
      );
      return asText(result.markdown);
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`concept-graph MCP server ready (bridge: ${SERVER_URL})`);
}
