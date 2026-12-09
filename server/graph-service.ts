import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ConceptEdgeRecord,
  ConceptNodeRecord,
  ContextPreviewItem,
  ContextPreviewResult,
  EdgeContextMode,
  EdgeRelation,
  GraphRecord,
  GraphSnapshot,
  NodeContextResult,
  NodeKind,
  NodeMessageRecord,
  NodeStatus,
  SubconceptSuggestion,
} from "../shared/types.js";
import {
  buildExpandPrompt,
  buildFollowUpPrompt,
  formatAncestorEntry,
  type CompiledAncestor,
} from "./prompts.js";

const VALID_STATUSES = new Set<NodeStatus>(["ghost", "learning", "mastered"]);
const VALID_KINDS = new Set<NodeKind>(["concept", "question", "summary", "note"]);
const VALID_RELATIONS = new Set<EdgeRelation>([
  "branches",
  "explains",
  "prerequisite",
  "compares",
  "merges",
  "splits",
]);
const VALID_CONTEXT_MODES = new Set<EdgeContextMode>([
  "summary",
  "full",
  "exclude",
]);

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

function normalizeTitle(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

function coerceStatus(v?: string): NodeStatus {
  if (v && VALID_STATUSES.has(v as NodeStatus)) return v as NodeStatus;
  return "learning";
}

function coerceKind(v?: string): NodeKind {
  if (v && VALID_KINDS.has(v as NodeKind)) return v as NodeKind;
  return "concept";
}

function coerceRelation(v?: string): EdgeRelation {
  if (v && VALID_RELATIONS.has(v as EdgeRelation)) return v as EdgeRelation;
  return "branches";
}

export function coerceContextMode(v?: string): EdgeContextMode {
  if (v && VALID_CONTEXT_MODES.has(v as EdgeContextMode)) {
    return v as EdgeContextMode;
  }
  return "summary";
}

function mapGraphRow(row: Record<string, unknown>): GraphRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    description: String(row.description ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapNodeRow(row: Record<string, unknown>): ConceptNodeRecord {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(String(row.tags ?? "[]"));
    if (Array.isArray(parsed)) tags = parsed.map(String);
  } catch {
    tags = [];
  }
  return {
    id: String(row.id),
    graphId: String(row.graph_id),
    title: String(row.title),
    question: String(row.question ?? ""),
    summary: String(row.summary ?? ""),
    content: String(row.content ?? ""),
    status: coerceStatus(String(row.status ?? "learning")),
    nodeKind: coerceKind(String(row.node_kind ?? "concept")),
    runner: String(row.runner ?? "manual"),
    tags,
    posX: typeof row.pos_x === "number" ? row.pos_x : null,
    posY: typeof row.pos_y === "number" ? row.pos_y : null,
    contentVersion: Number(row.content_version ?? 1),
    contextFingerprint: String(row.context_fingerprint ?? ""),
    previousContent: String(row.previous_content ?? ""),
    lastError: String(row.last_error ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapEdgeRow(row: Record<string, unknown>): ConceptEdgeRecord {
  return {
    id: String(row.id),
    graphId: String(row.graph_id),
    sourceId: String(row.source_id),
    targetId: String(row.target_id),
    relation: coerceRelation(String(row.relation ?? "branches")),
    label: String(row.label ?? ""),
    contextMode: coerceContextMode(String(row.context_mode ?? "summary")),
    createdAt: String(row.created_at),
  };
}

function mapMessageRow(row: Record<string, unknown>): NodeMessageRecord {
  return {
    id: String(row.id),
    nodeId: String(row.node_id),
    role: row.role === "user" ? "user" : "assistant",
    content: String(row.content ?? ""),
    runner: String(row.runner ?? "manual"),
    createdAt: String(row.created_at),
  };
}

export interface CreateNodeInput {
  graphId: string;
  title: string;
  question?: string;
  summary?: string;
  content?: string;
  status?: NodeStatus;
  nodeKind?: NodeKind;
  runner?: string;
  tags?: string[];
  posX?: number | null;
  posY?: number | null;
  parentIds?: string[];
  relation?: EdgeRelation;
  edgeLabel?: string;
  subconcepts?: SubconceptSuggestion[];
}

export interface UpdateNodePatch {
  title?: string;
  question?: string;
  summary?: string;
  content?: string;
  status?: NodeStatus;
  nodeKind?: NodeKind;
  runner?: string;
  tags?: string[];
  posX?: number | null;
  posY?: number | null;
  contextFingerprint?: string;
  previousContent?: string;
  lastError?: string;
}

export interface BranchConceptInput {
  title: string;
  question?: string;
  summary?: string;
  content?: string;
  status?: NodeStatus;
  nodeKind?: NodeKind;
  relation?: EdgeRelation;
  edgeLabel?: string;
  runner?: string;
  tags?: string[];
}

export interface SplitConceptItem {
  title: string;
  summary?: string;
  content?: string;
  question?: string;
  relation?: EdgeRelation;
  tags?: string[];
  subconcepts?: SubconceptSuggestion[];
}

export class GraphService {
  private txDepth = 0;

  constructor(private readonly db: DatabaseSync) {}

  withTransaction<T>(fn: () => T): T {
    if (this.txDepth === 0) {
      this.db.exec("BEGIN IMMEDIATE");
      this.txDepth++;
      try {
        const result = fn();
        this.db.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      } finally {
        this.txDepth--;
      }
    }

    const sp = `sp_${this.txDepth}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    this.txDepth++;
    try {
      const result = fn();
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (err) {
      try {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      this.txDepth--;
    }
  }

  listGraphs(): GraphRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM graphs ORDER BY updated_at DESC, created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map(mapGraphRow);
  }

  getGraph(graphId: string): GraphRecord | null {
    const row = this.db
      .prepare("SELECT * FROM graphs WHERE id = ?")
      .get(graphId) as Record<string, unknown> | undefined;
    return row ? mapGraphRow(row) : null;
  }

  createGraph(title: string, description = ""): GraphRecord {
    const now = new Date().toISOString();
    const id = makeId("g");
    this.db
      .prepare(
        `INSERT INTO graphs (id, title, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(id, title.trim() || "New Concept Study Map", description.trim(), now, now);
    return this.getGraph(id)!;
  }

  updateGraph(
    graphId: string,
    patch: { title?: string; description?: string }
  ): GraphRecord | null {
    const existing = this.getGraph(graphId);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE graphs SET title = ?, description = ?, updated_at = ? WHERE id = ?`
      )
      .run(
        patch.title !== undefined ? patch.title.trim() : existing.title,
        patch.description !== undefined
          ? patch.description.trim()
          : existing.description,
        now,
        graphId
      );
    return this.getGraph(graphId);
  }

  deleteGraph(graphId: string): boolean {
    const res = this.db.prepare("DELETE FROM graphs WHERE id = ?").run(graphId);
    return res.changes > 0;
  }

  touchGraph(graphId: string): void {
    this.db
      .prepare("UPDATE graphs SET updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), graphId);
  }

  getNode(nodeId: string): ConceptNodeRecord | null {
    const row = this.db
      .prepare("SELECT * FROM nodes WHERE id = ?")
      .get(nodeId) as Record<string, unknown> | undefined;
    return row ? mapNodeRow(row) : null;
  }

  private findDirectChildByNormalizedTitle(
    parentNodeId: string,
    title: string
  ): ConceptNodeRecord | null {
    const target = normalizeTitle(title);
    if (!target) return null;
    const rows = this.db
      .prepare(
        `SELECT n.* FROM edges e
         INNER JOIN nodes n ON n.id = e.target_id
         WHERE e.source_id = ?`
      )
      .all(parentNodeId) as Record<string, unknown>[];
    for (const row of rows) {
      if (normalizeTitle(String(row.title)) === target) {
        return mapNodeRow(row);
      }
    }
    return null;
  }

  getGraphSnapshot(graphId: string): GraphSnapshot | null {
    const graph = this.getGraph(graphId);
    if (!graph) return null;

    const nodeRows = this.db
      .prepare("SELECT * FROM nodes WHERE graph_id = ? ORDER BY created_at ASC")
      .all(graphId) as Record<string, unknown>[];
    const edgeRows = this.db
      .prepare("SELECT * FROM edges WHERE graph_id = ? ORDER BY created_at ASC")
      .all(graphId) as Record<string, unknown>[];

    const nodes = nodeRows.map(mapNodeRow);
    const edges = edgeRows.map(mapEdgeRow);

    const messagesByNode: Record<string, NodeMessageRecord[]> = {};
    if (nodes.length > 0) {
      const msgRows = this.db
        .prepare(
          `SELECT m.* FROM node_messages m
           INNER JOIN nodes n ON n.id = m.node_id
           WHERE n.graph_id = ?
           ORDER BY m.created_at ASC`
        )
        .all(graphId) as Record<string, unknown>[];
      for (const row of msgRows) {
        const msg = mapMessageRow(row);
        if (!messagesByNode[msg.nodeId]) messagesByNode[msg.nodeId] = [];
        messagesByNode[msg.nodeId].push(msg);
      }
    }

    // Compute stale flags from live upstream context fingerprint
    for (const n of nodes) {
      if (n.contextFingerprint && n.content) {
        const compiled = this.compileNodeContextFromGraph(
          n,
          nodes,
          edges,
          messagesByNode[n.id] ?? []
        );
        n.isStale = compiled.fingerprint !== n.contextFingerprint;
      } else {
        n.isStale = false;
      }
    }

    return { graph, nodes, edges, messagesByNode };
  }

  createNode(input: CreateNodeInput): {
    node: ConceptNodeRecord;
    spawnedGhosts: ConceptNodeRecord[];
    edges: ConceptEdgeRecord[];
  } {
    if (typeof input.title !== "string") {
      throw new Error("Node title must be a string");
    }

    return this.withTransaction(() => {
      const graph = this.getGraph(input.graphId);
      if (!graph) {
        throw new Error(`Graph not found: ${input.graphId}`);
      }

      const now = new Date().toISOString();
      const id = makeId("n");
      const status = coerceStatus(input.status);
      const nodeKind = coerceKind(input.nodeKind);
      const tags = Array.isArray(input.tags) ? input.tags.map(String) : [];

      this.db
        .prepare(
          `INSERT INTO nodes (id, graph_id, title, question, summary, content, status, node_kind, runner, tags, pos_x, pos_y, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.graphId,
          input.title.trim() || "Untitled Concept",
          (input.question ?? "").trim(),
          (input.summary ?? "").trim(),
          input.content ?? "",
          status,
          nodeKind,
          input.runner ?? "manual",
          JSON.stringify(tags),
          input.posX ?? null,
          input.posY ?? null,
          now,
          now
        );

      const createdEdges: ConceptEdgeRecord[] = [];
      const relation = coerceRelation(input.relation);
      for (const parentId of input.parentIds ?? []) {
        const parent = this.getNode(parentId);
        if (parent && parent.graphId === input.graphId && parent.id !== id) {
          const edge = this.linkNodes(
            input.graphId,
            parent.id,
            id,
            relation,
            input.edgeLabel ?? ""
          );
          if (edge) createdEdges.push(edge);
        }
      }

      const spawnedGhosts =
        input.subconcepts && input.subconcepts.length > 0
          ? this.spawnGhostSubconcepts(id, input.subconcepts)
          : [];

      this.touchGraph(input.graphId);
      return {
        node: this.getNode(id)!,
        spawnedGhosts,
        edges: createdEdges,
      };
    });
  }

  spawnGhostSubconcepts(
    parentNodeId: string,
    suggestions: SubconceptSuggestion[],
    runnerOverride?: string
  ): ConceptNodeRecord[] {
    return this.withTransaction(() => {
      const parent = this.getNode(parentNodeId);
      if (!parent) return [];

      const created: ConceptNodeRecord[] = [];
      const seen = new Set<string>([normalizeTitle(parent.title)]);

      for (const s of suggestions) {
        const title = (s.title || "").trim();
        const norm = normalizeTitle(title);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);

        const existingChild = this.findDirectChildByNormalizedTitle(
          parent.id,
          title
        );
        if (existingChild) {
          continue;
        }

        const res = this.createNode({
          graphId: parent.graphId,
          title,
          question: (
            s.question || `Explain the core principles and examples of ${title}.`
          ).trim(),
          summary: (s.summary || "").trim(),
          content: "",
          status: "ghost",
          nodeKind: "concept",
          runner: runnerOverride || parent.runner,
          parentIds: [parent.id],
          relation: coerceRelation(s.relation),
        });
        created.push(res.node);
      }

      return created;
    });
  }

  updateNode(nodeId: string, patch: UpdateNodePatch): ConceptNodeRecord | null {
    const existing = this.getNode(nodeId);
    if (!existing) return null;

    const nextTitle =
      patch.title !== undefined ? patch.title.trim() : existing.title;
    const nextQuestion =
      patch.question !== undefined ? patch.question.trim() : existing.question;
    const nextSummary =
      patch.summary !== undefined ? patch.summary.trim() : existing.summary;
    const nextContent =
      patch.content !== undefined ? patch.content : existing.content;

    const semanticChanged =
      nextTitle !== existing.title ||
      nextQuestion !== existing.question ||
      nextSummary !== existing.summary ||
      nextContent !== existing.content;

    const nextVersion = semanticChanged
      ? existing.contentVersion + 1
      : existing.contentVersion;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE nodes
         SET title = ?, question = ?, summary = ?, content = ?, status = ?, node_kind = ?, runner = ?, tags = ?, pos_x = ?, pos_y = ?,
             content_version = ?, context_fingerprint = ?, previous_content = ?, last_error = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextTitle,
        nextQuestion,
        nextSummary,
        nextContent,
        patch.status !== undefined ? coerceStatus(patch.status) : existing.status,
        patch.nodeKind !== undefined
          ? coerceKind(patch.nodeKind)
          : existing.nodeKind,
        patch.runner !== undefined ? patch.runner : existing.runner,
        patch.tags !== undefined
          ? JSON.stringify(patch.tags)
          : JSON.stringify(existing.tags),
        patch.posX !== undefined ? patch.posX : existing.posX,
        patch.posY !== undefined ? patch.posY : existing.posY,
        nextVersion,
        patch.contextFingerprint !== undefined
          ? patch.contextFingerprint
          : existing.contextFingerprint,
        patch.previousContent !== undefined
          ? patch.previousContent
          : existing.previousContent,
        patch.lastError !== undefined ? patch.lastError : existing.lastError,
        now,
        nodeId
      );

    this.touchGraph(existing.graphId);
    return this.getNode(nodeId);
  }

  updateNodeIfVersionMatches(
    nodeId: string,
    expectedVersion: number,
    buildPatch: (latest: ConceptNodeRecord) => UpdateNodePatch
  ):
    | { status: "missing" }
    | { status: "conflict"; latest: ConceptNodeRecord }
    | { status: "updated"; node: ConceptNodeRecord } {
    return this.withTransaction(() => {
      const latest = this.getNode(nodeId);
      if (!latest) return { status: "missing" };
      if (latest.contentVersion !== expectedVersion) {
        return { status: "conflict", latest };
      }
      const patch = buildPatch(latest);
      // Preserve 'mastered' status if user marked it mastered while runner was working
      if (latest.status === "mastered" && patch.status === "learning") {
        patch.status = "mastered";
      }
      const updated = this.updateNode(nodeId, patch)!;
      return { status: "updated", node: updated };
    });
  }

  batchUpdatePositions(
    graphId: string,
    positions: Array<{ id: string; posX: number; posY: number }>
  ): number {
    if (positions.length === 0) return 0;
    return this.withTransaction(() => {
      const stmt = this.db.prepare(
        `UPDATE nodes SET pos_x = ?, pos_y = ? WHERE id = ? AND graph_id = ?`
      );
      let updatedCount = 0;
      for (const p of positions) {
        if (
          typeof p.id !== "string" ||
          typeof p.posX !== "number" ||
          typeof p.posY !== "number" ||
          !Number.isFinite(p.posX) ||
          !Number.isFinite(p.posY)
        ) {
          continue;
        }
        const res = stmt.run(
          Math.round(p.posX),
          Math.round(p.posY),
          p.id,
          graphId
        );
        updatedCount += Number(res.changes);
      }
      return updatedCount;
    });
  }

  deleteNode(
    nodeId: string,
    options: { cascadeGhosts?: boolean } = {}
  ): { deletedIds: string[] } {
    return this.withTransaction(() => {
      const existing = this.getNode(nodeId);
      if (!existing) return { deletedIds: [] };

      const toDelete = new Set<string>([nodeId]);
      if (options.cascadeGhosts) {
        const childRows = this.db
          .prepare(
            `SELECT n.id, n.status FROM edges e
             INNER JOIN nodes n ON n.id = e.target_id
             WHERE e.source_id = ?`
          )
          .all(nodeId) as Array<{ id: string; status: string }>;
        for (const child of childRows) {
          if (child.status !== "ghost") continue;
          const parentCount = this.db
            .prepare("SELECT COUNT(*) as count FROM edges WHERE target_id = ?")
            .get(child.id) as { count: number };
          if (parentCount.count <= 1) {
            toDelete.add(child.id);
          }
        }
      }

      const delStmt = this.db.prepare("DELETE FROM nodes WHERE id = ?");
      for (const id of toDelete) {
        delStmt.run(id);
      }

      this.touchGraph(existing.graphId);
      return { deletedIds: Array.from(toDelete) };
    });
  }

  branchConcepts(
    parentNodeId: string,
    concepts: BranchConceptInput[]
  ): {
    created: ConceptNodeRecord[];
    linkedExisting: ConceptNodeRecord[];
    edges: ConceptEdgeRecord[];
  } {
    for (const item of concepts) {
      if (!item || typeof item.title !== "string" || !item.title.trim()) {
        throw new Error("Every concept in branchConcepts must have a non-empty string title");
      }
    }

    return this.withTransaction(() => {
      const parent = this.getNode(parentNodeId);
      if (!parent) {
        throw new Error(`Parent node not found: ${parentNodeId}`);
      }

      const created: ConceptNodeRecord[] = [];
      const linkedExisting: ConceptNodeRecord[] = [];
      const edges: ConceptEdgeRecord[] = [];
      const seen = new Set<string>([normalizeTitle(parent.title)]);

      for (const item of concepts) {
        const title = item.title.trim();
        const norm = normalizeTitle(title);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);

        const relation = coerceRelation(item.relation);
        const existingChild = this.findDirectChildByNormalizedTitle(
          parent.id,
          title
        );
        if (existingChild) {
          const edge = this.linkNodes(
            parent.graphId,
            parent.id,
            existingChild.id,
            relation,
            item.edgeLabel ?? "",
            undefined,
            true
          );
          if (edge) edges.push(edge);
          linkedExisting.push(existingChild);
          continue;
        }

        const status: NodeStatus =
          item.status !== undefined
            ? coerceStatus(item.status)
            : item.content && item.content.trim().length > 0
              ? "learning"
              : "ghost";

        const res = this.createNode({
          graphId: parent.graphId,
          title,
          question:
            item.question ??
            `Explain the core concepts and relationships of ${title}.`,
          summary: item.summary ?? "",
          content: item.content ?? "",
          status,
          nodeKind: item.nodeKind ?? "concept",
          runner: item.runner ?? parent.runner ?? "manual",
          tags: item.tags ?? [],
          parentIds: [parent.id],
          relation,
          edgeLabel: item.edgeLabel ?? "",
        });
        created.push(res.node);
        edges.push(...res.edges);
      }

      return { created, linkedExisting, edges };
    });
  }

  splitNodeFromPlan(
    nodeId: string,
    items: SplitConceptItem[],
    parentSummary?: string,
    expectedParentVersion?: number
  ): {
    parent: ConceptNodeRecord;
    children: ConceptNodeRecord[];
    edges: ConceptEdgeRecord[];
  } {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error("splitNodeFromPlan requires a non-empty items array");
    }
    for (const item of items) {
      if (!item || typeof item.title !== "string" || !item.title.trim()) {
        throw new Error("Every split item must have a non-empty string title");
      }
      if (item.summary !== undefined && typeof item.summary !== "string") {
        throw new Error("Split item summary must be a string");
      }
      if (item.content !== undefined && typeof item.content !== "string") {
        throw new Error("Split item content must be a string");
      }
    }

    return this.withTransaction(() => {
      const parent = this.getNode(nodeId);
      if (!parent) {
        throw new Error(`Node not found: ${nodeId}`);
      }

      const allowParentSummaryUpdate =
        expectedParentVersion === undefined ||
        parent.contentVersion === expectedParentVersion;

      if (allowParentSummaryUpdate && parentSummary && parentSummary.trim()) {
        this.updateNode(nodeId, { summary: parentSummary.trim() });
      }

      const children: ConceptNodeRecord[] = [];
      const edges: ConceptEdgeRecord[] = [];

      for (const item of items) {
        const title = item.title.trim();
        const relation = coerceRelation(item.relation ?? "splits");
        const existingChild = this.findDirectChildByNormalizedTitle(
          parent.id,
          title
        );

        if (existingChild && existingChild.id !== parent.id) {
          const isUneditedGhost =
            existingChild.status === "ghost" && !existingChild.content.trim();
          const updated =
            isUneditedGhost && item.content
              ? this.updateNode(existingChild.id, {
                  summary: item.summary ?? existingChild.summary,
                  content: item.content,
                  status: "learning",
                  question: item.question ?? existingChild.question,
                  tags: item.tags ?? existingChild.tags,
                })!
              : existingChild;
          const edge = this.linkNodes(
            parent.graphId,
            parent.id,
            existingChild.id,
            relation,
            "",
            undefined,
            true
          );
          if (edge) edges.push(edge);
          children.push(updated);
          continue;
        }

        const hasContent = Boolean(
          item.content && item.content.trim().length > 0
        );
        const res = this.createNode({
          graphId: parent.graphId,
          title,
          question:
            item.question ??
            `Explain '${title}' derived from ${parent.title} in depth.`,
          summary: item.summary ?? "",
          content: item.content ?? "",
          status: hasContent ? "learning" : "ghost",
          nodeKind: "concept",
          runner: parent.runner,
          tags: item.tags ?? [],
          parentIds: [parent.id],
          relation,
          subconcepts: item.subconcepts,
        });
        children.push(res.node);
        edges.push(...res.edges);
      }

      return {
        parent: this.getNode(nodeId)!,
        children,
        edges,
      };
    });
  }

  linkNodes(
    graphId: string,
    sourceId: string,
    targetId: string,
    relation: EdgeRelation = "branches",
    label = "",
    contextMode: EdgeContextMode = "summary",
    updateExistingRelation = false
  ): ConceptEdgeRecord | null {
    if (sourceId === targetId) return null;
    const source = this.getNode(sourceId);
    const target = this.getNode(targetId);
    if (!source || !target) return null;
    if (source.graphId !== graphId || target.graphId !== graphId) return null;

    const existing = this.db
      .prepare(
        "SELECT * FROM edges WHERE graph_id = ? AND source_id = ? AND target_id = ?"
      )
      .get(graphId, sourceId, targetId) as Record<string, unknown> | undefined;

    if (existing) {
      if (updateExistingRelation) {
        const nextRel = coerceRelation(relation);
        this.db
          .prepare("UPDATE edges SET relation = ?, label = ? WHERE id = ?")
          .run(nextRel, label.trim() || String(existing.label ?? ""), String(existing.id));
        this.touchGraph(graphId);
        const refreshed = this.db
          .prepare("SELECT * FROM edges WHERE id = ?")
          .get(String(existing.id)) as Record<string, unknown>;
        return mapEdgeRow(refreshed);
      }
      return mapEdgeRow(existing);
    }

    const id = makeId("e");
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO edges (id, graph_id, source_id, target_id, relation, label, context_mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        graphId,
        sourceId,
        targetId,
        coerceRelation(relation),
        label.trim(),
        coerceContextMode(contextMode),
        now
      );
    this.touchGraph(graphId);

    const inserted = this.db
      .prepare("SELECT * FROM edges WHERE id = ?")
      .get(id) as Record<string, unknown>;
    return mapEdgeRow(inserted);
  }

  getEdge(edgeId: string): ConceptEdgeRecord | null {
    const row = this.db
      .prepare("SELECT * FROM edges WHERE id = ?")
      .get(edgeId) as Record<string, unknown> | undefined;
    return row ? mapEdgeRow(row) : null;
  }

  updateEdge(
    edgeId: string,
    patch: {
      relation?: EdgeRelation;
      label?: string;
      contextMode?: EdgeContextMode;
    }
  ): ConceptEdgeRecord | null {
    const existing = this.getEdge(edgeId);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE edges SET relation = ?, label = ?, context_mode = ? WHERE id = ?`
      )
      .run(
        patch.relation !== undefined
          ? coerceRelation(patch.relation)
          : existing.relation,
        patch.label !== undefined ? patch.label.trim() : existing.label,
        patch.contextMode !== undefined
          ? coerceContextMode(patch.contextMode)
          : existing.contextMode,
        edgeId
      );
    this.touchGraph(existing.graphId);
    return this.getEdge(edgeId);
  }

  deleteEdge(edgeId: string): boolean {
    const row = this.db
      .prepare("SELECT graph_id FROM edges WHERE id = ?")
      .get(edgeId) as { graph_id: string } | undefined;
    if (!row) return false;
    const res = this.db.prepare("DELETE FROM edges WHERE id = ?").run(edgeId);
    if (res.changes > 0) this.touchGraph(row.graph_id);
    return res.changes > 0;
  }

  unlinkNodes(graphId: string, sourceId: string, targetId: string): boolean {
    const res = this.db
      .prepare(
        "DELETE FROM edges WHERE graph_id = ? AND source_id = ? AND target_id = ?"
      )
      .run(graphId, sourceId, targetId);
    if (res.changes > 0) {
      this.touchGraph(graphId);
      return true;
    }
    return false;
  }

  addNodeMessage(
    nodeId: string,
    role: "user" | "assistant",
    content: string,
    runner = "manual"
  ): NodeMessageRecord {
    const node = this.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    const id = makeId("m");
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO node_messages (id, node_id, role, content, runner, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, nodeId, role, content, runner, now);
    this.touchGraph(node.graphId);
    return { id, nodeId, role, content, runner, createdAt: now };
  }

  getNodeMessages(nodeId: string): NodeMessageRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM node_messages WHERE node_id = ? ORDER BY created_at ASC")
      .all(nodeId) as Record<string, unknown>[];
    return rows.map(mapMessageRow);
  }

  /**
   * Cycle-safe upstream walk returning ordered ancestors: [Root, ..., Parent, Target].
   * Strictly excludes unrelated sibling branches and (when respectContextMode=true)
   * skips edges marked `exclude`.
   */
  getAncestorContext(
    nodeId: string,
    maxHops = 6,
    options: { respectContextMode?: boolean } = {}
  ): ConceptNodeRecord[] {
    const compiled = this.getCompiledAncestors(nodeId, maxHops, options);
    const target = this.getNode(nodeId);
    if (!target) return [];
    return [...compiled.map((c) => c.node), target];
  }

  getCompiledAncestors(
    nodeId: string,
    maxHops = 6,
    options: { respectContextMode?: boolean } = {}
  ): CompiledAncestor[] {
    const target = this.getNode(nodeId);
    if (!target) return [];
    const nodeRows = this.db
      .prepare("SELECT * FROM nodes WHERE graph_id = ?")
      .all(target.graphId) as Record<string, unknown>[];
    const edgeRows = this.db
      .prepare("SELECT * FROM edges WHERE graph_id = ? ORDER BY created_at ASC")
      .all(target.graphId) as Record<string, unknown>[];
    return this.collectCompiledAncestorsInMemory(
      target.id,
      nodeRows.map(mapNodeRow),
      edgeRows.map(mapEdgeRow),
      maxHops,
      options.respectContextMode ?? true
    );
  }

  private collectCompiledAncestorsInMemory(
    targetNodeId: string,
    nodes: ConceptNodeRecord[],
    edges: ConceptEdgeRecord[],
    maxHops = 6,
    respectContextMode = true
  ): CompiledAncestor[] {
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const modeByNodeId = new Map<string, "summary" | "full">();
    const order: string[] = [];
    const visited = new Set<string>([targetNodeId]);
    let frontier: string[] = [targetNodeId];

    for (let depth = 0; depth < maxHops && frontier.length > 0; depth++) {
      const nextFrontier: string[] = [];
      for (const curId of frontier) {
        for (const e of edges) {
          if (e.targetId !== curId) continue;
          if (respectContextMode && e.contextMode === "exclude") continue;
          const parent = nodeById.get(e.sourceId);
          if (!parent) continue;

          const edgeMode: "summary" | "full" =
            e.contextMode === "full" ? "full" : "summary";
          const existingMode = modeByNodeId.get(parent.id);
          if (!existingMode || (existingMode === "summary" && edgeMode === "full")) {
            modeByNodeId.set(parent.id, edgeMode);
          }

          if (!visited.has(parent.id)) {
            visited.add(parent.id);
            order.push(parent.id);
            nextFrontier.push(parent.id);
          }
        }
      }
      frontier = nextFrontier;
    }

    order.reverse();
    return order
      .map((id) => {
        const node = nodeById.get(id);
        if (!node) return null;
        return {
          node,
          effectiveMode: modeByNodeId.get(id) ?? "summary",
        };
      })
      .filter((x): x is CompiledAncestor => Boolean(x));
  }

  private compileNodeContextFromGraph(
    node: ConceptNodeRecord,
    nodes: ConceptNodeRecord[],
    edges: ConceptEdgeRecord[],
    messages: NodeMessageRecord[],
    opts?: {
      questionOverride?: string;
      followUpMessage?: string;
      mode?: "expand" | "chat" | "preview";
    }
  ): {
    ancestors: CompiledAncestor[];
    fingerprint: string;
    prompt: string;
    preview: ContextPreviewResult;
  } {
    const effectiveNode =
      opts?.questionOverride && opts.questionOverride.trim()
        ? { ...node, question: opts.questionOverride.trim() }
        : node;

    const ancestors = this.collectCompiledAncestorsInMemory(
      effectiveNode.id,
      nodes,
      edges,
      6,
      true
    );

    const formattedEntries = ancestors.map((a, idx) =>
      formatAncestorEntry(a, idx)
    );
    const previewItems: ContextPreviewItem[] = ancestors.map((a, idx) => ({
      nodeId: a.node.id,
      title: a.node.title,
      mode: a.effectiveMode,
      excerpt: formattedEntries[idx].excerpt,
      truncated: formattedEntries[idx].truncated,
    }));

    // Hash the exact formatted ancestor text that actually enters the prompt
    // so stale detection matches prompt changes 1:1 (including summary fallback and slice limits).
    const fingerprint = crypto
      .createHash("sha256")
      .update(formattedEntries.map((f, i) => `${ancestors[i].node.id}:${f.text}`).join("\n===\n"))
      .digest("hex")
      .slice(0, 16);

    let prompt = "";
    let truncatedCurrentContent = false;
    let messageCount = 0;

    if (opts?.followUpMessage !== undefined) {
      const follow = buildFollowUpPrompt(
        effectiveNode,
        ancestors,
        messages,
        opts.followUpMessage
      );
      prompt = follow.prompt;
      truncatedCurrentContent = follow.truncatedCurrentContent;
      messageCount = follow.messageCount;
    } else if (
      opts?.mode === "preview" &&
      effectiveNode.content &&
      messages.length > 0
    ) {
      const follow = buildFollowUpPrompt(
        effectiveNode,
        ancestors,
        messages,
        "(Context included on your next follow-up question)"
      );
      prompt = follow.prompt;
      truncatedCurrentContent = follow.truncatedCurrentContent;
      messageCount = follow.messageCount;
    } else {
      prompt = buildExpandPrompt(effectiveNode, ancestors);
      truncatedCurrentContent = false;
      messageCount = 0;
    }

    const estimatedTokens = Math.max(1, Math.ceil(prompt.length / 3.2));

    return {
      ancestors,
      fingerprint,
      prompt,
      preview: {
        nodeId: effectiveNode.id,
        ancestorCount: ancestors.length,
        messageCount,
        estimatedTokens,
        items: previewItems,
        truncatedCurrentContent,
        promptPreview: prompt,
      },
    };
  }

  compileNodeContext(
    nodeId: string,
    opts?: {
      questionOverride?: string;
      followUpMessage?: string;
      mode?: "expand" | "chat" | "preview";
    }
  ): {
    node: ConceptNodeRecord;
    ancestors: CompiledAncestor[];
    fingerprint: string;
    prompt: string;
    preview: ContextPreviewResult;
  } | null {
    const node = this.getNode(nodeId);
    if (!node) return null;
    const nodeRows = this.db
      .prepare("SELECT * FROM nodes WHERE graph_id = ?")
      .all(node.graphId) as Record<string, unknown>[];
    const edgeRows = this.db
      .prepare("SELECT * FROM edges WHERE graph_id = ? ORDER BY created_at ASC")
      .all(node.graphId) as Record<string, unknown>[];
    const messages = this.getNodeMessages(nodeId);
    const compiled = this.compileNodeContextFromGraph(
      node,
      nodeRows.map(mapNodeRow),
      edgeRows.map(mapEdgeRow),
      messages,
      opts
    );
    return { node, ...compiled };
  }

  getNodeContext(nodeId: string): NodeContextResult | null {
    const node = this.getNode(nodeId);
    if (!node) return null;

    const compiled = this.compileNodeContext(nodeId);
    if (compiled && node.contextFingerprint && node.content) {
      node.isStale = compiled.fingerprint !== node.contextFingerprint;
    } else {
      node.isStale = false;
    }

    const ancestors = (compiled?.ancestors ?? []).map((a) => a.node);

    const childRows = this.db
      .prepare(
        `SELECT n.* FROM edges e
         INNER JOIN nodes n ON n.id = e.target_id
         WHERE e.source_id = ?
         ORDER BY e.created_at ASC`
      )
      .all(nodeId) as Record<string, unknown>[];
    const children = childRows.map(mapNodeRow);

    const edgeRows = this.db
      .prepare(
        "SELECT * FROM edges WHERE source_id = ? OR target_id = ? ORDER BY created_at ASC"
      )
      .all(nodeId, nodeId) as Record<string, unknown>[];

    return {
      node,
      ancestors,
      children,
      messages: this.getNodeMessages(nodeId),
      edges: edgeRows.map(mapEdgeRow),
    };
  }

  exportMarkdown(graphId: string): string {
    const snapshot = this.getGraphSnapshot(graphId);
    if (!snapshot) throw new Error(`Graph not found: ${graphId}`);

    const { graph, nodes, edges, messagesByNode } = snapshot;
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const outEdgesByNode = new Map<string, ConceptEdgeRecord[]>();
    const inEdgesByNode = new Map<string, ConceptEdgeRecord[]>();

    for (const e of edges) {
      if (!outEdgesByNode.has(e.sourceId)) outEdgesByNode.set(e.sourceId, []);
      outEdgesByNode.get(e.sourceId)!.push(e);
      if (!inEdgesByNode.has(e.targetId)) inEdgesByNode.set(e.targetId, []);
      inEdgesByNode.get(e.targetId)!.push(e);
    }

    const lines: string[] = [];
    lines.push(`# ${graph.title}`);
    lines.push("");
    if (graph.description) {
      lines.push(`> ${graph.description}`);
      lines.push("");
    }

    const masteredCount = nodes.filter((n) => n.status === "mastered").length;
    const learningCount = nodes.filter((n) => n.status === "learning").length;
    const ghostCount = nodes.filter((n) => n.status === "ghost").length;
    lines.push(
      `- **Progress**: Mastered ${masteredCount} · Learning ${learningCount} · Unexplored (Ghost) ${ghostCount}`
    );
    lines.push("");

    lines.push("## Study Checklist");
    lines.push("");
    for (const n of nodes) {
      const box = n.status === "mastered" ? "x" : " ";
      const badge =
        n.status === "ghost"
          ? " *(unexplored)*"
          : n.status === "learning"
            ? " *(learning)*"
            : " *(mastered)*";
      lines.push(`- [${box}] [[${n.title}]]${badge}`);
    }
    lines.push("");

    if (nodes.length > 0) {
      lines.push("## Concept Map (Mermaid)");
      lines.push("");
      lines.push("```mermaid");
      lines.push("flowchart LR");
      for (const n of nodes) {
        const safeLabel = n.title.replace(/"/g, "'");
        if (n.status === "ghost") {
          lines.push(`  ${n.id}["? ${safeLabel}"]`);
        } else if (n.status === "mastered") {
          lines.push(`  ${n.id}["✓ ${safeLabel}"]`);
        } else {
          lines.push(`  ${n.id}["${safeLabel}"]`);
        }
      }
      for (const e of edges) {
        const label = e.label || e.relation;
        lines.push(`  ${e.sourceId} -->|${label}| ${e.targetId}`);
      }
      lines.push("```");
      lines.push("");
    }

    lines.push("## Concept Notes");
    lines.push("");
    for (const n of nodes) {
      const statusLabel =
        n.status === "mastered"
          ? "Mastered"
          : n.status === "learning"
            ? "Learning"
            : "Unexplored (Ghost)";
      lines.push(`### ${n.title}`);
      lines.push("");
      lines.push(`- **Status**: ${statusLabel} · **Runner**: \`${n.runner}\``);

      const parents = (inEdgesByNode.get(n.id) ?? [])
        .map((e) => nodeById.get(e.sourceId))
        .filter((p): p is ConceptNodeRecord => Boolean(p));
      if (parents.length > 0) {
        lines.push(
          `- **Parents**: ${parents.map((p) => `[[${p.title}]]`).join(", ")}`
        );
      }

      const children = (outEdgesByNode.get(n.id) ?? [])
        .map((e) => ({ edge: e, target: nodeById.get(e.targetId) }))
        .filter(
          (x): x is { edge: ConceptEdgeRecord; target: ConceptNodeRecord } =>
            Boolean(x.target)
        );
      if (children.length > 0) {
        lines.push(
          `- **Derived Concepts**: ${children
            .map((c) => `[[${c.target.title}]] (${c.edge.relation})`)
            .join(", ")}`
        );
      }
      if (n.question) {
        lines.push(`- **Question**: ${n.question}`);
      }
      if (n.summary) {
        lines.push(`- **Summary**: ${n.summary}`);
      }
      lines.push("");
      if (n.content.trim()) {
        lines.push(n.content.trim());
        lines.push("");
      }

      const msgs = messagesByNode[n.id] ?? [];
      if (msgs.length > 0) {
        lines.push("#### Follow-up Q&A");
        lines.push("");
        for (const m of msgs) {
          const who = m.role === "user" ? "Q" : "A";
          lines.push(`**${who}:** ${m.content.trim()}`);
          lines.push("");
        }
      }
    }

    return lines.join("\n");
  }
}

export interface ParsedLearningResponse {
  content: string;
  title?: string;
  summary?: string;
  subconcepts: SubconceptSuggestion[];
}

function sanitizeSubconcepts(raw: unknown): SubconceptSuggestion[] {
  if (!Array.isArray(raw)) return [];
  const list: SubconceptSuggestion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!title) continue;
    const question =
      typeof obj.question === "string" && obj.question.trim()
        ? obj.question.trim()
        : `Explain the core concepts and examples of ${title}.`;
    const relation = coerceRelation(
      typeof obj.relation === "string" ? obj.relation : "branches"
    );
    const summary =
      typeof obj.summary === "string" ? obj.summary.trim() : undefined;
    list.push({ title, question, relation, summary });
  }
  return list.slice(0, 6);
}

interface FencedBlock {
  lang: string;
  body: string;
  startLine: number;
  endLine: number;
}

function scanFencedBlocks(text: string): {
  lines: string[];
  blocks: FencedBlock[];
} {
  const lines = text.split(/\r?\n/);
  const blocks: FencedBlock[] = [];
  let inBlock = false;
  let fenceLen = 0;
  let openLang = "";
  let startLine = -1;
  let bodyLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!inBlock) {
      const m = trimmed.match(/^(`{3,})(.*)$/);
      if (m) {
        inBlock = true;
        fenceLen = m[1].length;
        openLang = m[2].trim().toLowerCase();
        startLine = i;
        bodyLines = [];
      }
    } else {
      const closeMatch = trimmed.match(/^(`{3,})\s*$/);
      if (closeMatch && closeMatch[1].length >= fenceLen) {
        blocks.push({
          lang: openLang,
          body: bodyLines.join("\n").trim(),
          startLine,
          endLine: i,
        });
        inBlock = false;
        fenceLen = 0;
        openLang = "";
        startLine = -1;
        bodyLines = [];
      } else {
        bodyLines.push(line);
      }
    }
  }

  return { lines, blocks };
}

/**
 * Parses ONLY the trailing metadata block at the very end of the response
 * without matching earlier ```json examples inside the learning prose.
 */
export function parseLearningResponse(rawText: string): ParsedLearningResponse {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { content: "", subconcepts: [] };
  }

  const { lines, blocks } = scanFencedBlocks(trimmed);
  if (blocks.length === 0) {
    return { content: trimmed, subconcepts: [] };
  }

  const last = blocks[blocks.length - 1];
  const trailingText = lines
    .slice(last.endLine + 1)
    .join("\n")
    .trim();
  if (trailingText.length > 0) {
    // Non-whitespace prose follows the last code fence -> it is an inline example, not trailing meta.
    return { content: trimmed, subconcepts: [] };
  }

  const isMetaTag = last.lang === "concept-graph-meta";
  const isJsonTag = last.lang === "json" || last.lang === "";
  if (!isMetaTag && !isJsonTag) {
    return { content: trimmed, subconcepts: [] };
  }

  try {
    const parsed = JSON.parse(last.body) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { content: trimmed, subconcepts: [] };
    }
    const isMetaShape = isMetaTag
      ? "subconcepts" in parsed || "summary" in parsed || "title" in parsed
      : Array.isArray(parsed.subconcepts);
    if (!isMetaShape) {
      return { content: trimmed, subconcepts: [] };
    }
    const cleanBody = lines.slice(0, last.startLine).join("\n").trim();
    return {
      content: cleanBody || trimmed,
      title: typeof parsed.title === "string" ? parsed.title.trim() : undefined,
      summary:
        typeof parsed.summary === "string" ? parsed.summary.trim() : undefined,
      subconcepts: sanitizeSubconcepts(parsed.subconcepts),
    };
  } catch {
    return { content: trimmed, subconcepts: [] };
  }
}

export interface ParsedSplitResponse {
  parentSummary?: string;
  items: SplitConceptItem[];
}

export function parseSplitResponse(rawText: string): ParsedSplitResponse {
  const trimmed = rawText.trim();
  const { blocks } = scanFencedBlocks(trimmed);
  const candidates = blocks
    .filter((b) => b.lang === "json" || b.lang === "concept-graph-split" || b.lang === "")
    .map((b) => b.body);
  if (candidates.length === 0) {
    candidates.push(trimmed);
  }

  for (let i = candidates.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(candidates[i]) as unknown;
      let rawItems: unknown[] = [];
      let parentSummary: string | undefined;

      if (Array.isArray(parsed)) {
        rawItems = parsed;
      } else if (parsed && typeof parsed === "object") {
        const obj = parsed as Record<string, unknown>;
        if (typeof obj.parentSummary === "string") {
          parentSummary = obj.parentSummary.trim();
        }
        if (Array.isArray(obj.items)) rawItems = obj.items;
        else if (Array.isArray(obj.concepts)) rawItems = obj.concepts;
      }

      const items: SplitConceptItem[] = [];
      for (const raw of rawItems) {
        if (!raw || typeof raw !== "object") continue;
        const obj = raw as Record<string, unknown>;
        const title = typeof obj.title === "string" ? obj.title.trim() : "";
        if (!title) continue;
        items.push({
          title,
          summary: typeof obj.summary === "string" ? obj.summary.trim() : "",
          content: typeof obj.content === "string" ? obj.content.trim() : "",
          question:
            typeof obj.question === "string" ? obj.question.trim() : undefined,
          relation: coerceRelation(
            typeof obj.relation === "string" ? obj.relation : "splits"
          ),
          tags: Array.isArray(obj.tags) ? obj.tags.map(String) : undefined,
          subconcepts: sanitizeSubconcepts(obj.subconcepts),
        });
      }

      if (items.length > 0) {
        return { parentSummary, items: items.slice(0, 8) };
      }
    } catch {
      // try next candidate
    }
  }

  return { items: [] };
}
