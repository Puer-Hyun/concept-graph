import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { WebSocketServer, WebSocket } from "ws";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase, resolveDbPath } from "./db.js";
import {
  GraphService,
  parseLearningResponse,
  parseSplitResponse,
} from "./graph-service.js";
import {
  buildLearnSystemPrompt,
  buildMergePrompt,
  buildMergeSystemPrompt,
  buildSplitPrompt,
  buildSplitSystemPrompt,
} from "./prompts.js";
import {
  detectRunners,
  discoverRunnerModels,
  parseRunnerId,
  runLearningPrompt,
} from "./runners.js";
import type {
  EdgeRelation,
  RunnerId,
  WsServerEvent,
} from "../shared/types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveWebDistDir(): string | null {
  const candidates = [
    path.resolve(__dirname, "../web"),
    path.resolve(__dirname, "../../dist/web"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) {
      return dir;
    }
  }
  return null;
}

const LOCAL_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

export interface AppServerHandle {
  app: express.Express;
  server: http.Server;
  wss: WebSocketServer;
  db: DatabaseSync;
  service: GraphService;
  broadcast: (event: WsServerEvent) => void;
  close: () => Promise<void>;
}

export function createAppServer(options?: { dbPath?: string }): AppServerHandle {
  const dbPath = resolveDbPath(options?.dbPath);
  const db = openDatabase(options?.dbPath);
  const service = new GraphService(db);

  const app = express();
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin || LOCAL_ORIGIN_REGEX.test(origin)) {
          cb(null, true);
        } else {
          cb(new Error("Origin not allowed by ConceptGraph CORS policy"));
        }
      },
    })
  );
  app.use(express.json({ limit: "4mb" }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    verifyClient: (info, done) => {
      const origin = info.origin;
      if (!origin || LOCAL_ORIGIN_REGEX.test(origin)) {
        done(true);
      } else {
        done(false, 403, "Origin not allowed");
      }
    },
  });
  const activeBusyByGraph = new Map<string, Map<string, number>>();

  const broadcast = (event: WsServerEvent) => {
    const payload = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  const setNodeBusy = (graphId: string, nodeId: string, busy: boolean) => {
    let counts = activeBusyByGraph.get(graphId);
    if (busy) {
      if (!counts) {
        counts = new Map();
        activeBusyByGraph.set(graphId, counts);
      }
      counts.set(nodeId, (counts.get(nodeId) ?? 0) + 1);
      broadcast({ type: "node:busy", graphId, nodeId, busy: true });
    } else if (counts) {
      const cur = counts.get(nodeId) ?? 0;
      if (cur <= 1) {
        counts.delete(nodeId);
        if (counts.size === 0) activeBusyByGraph.delete(graphId);
        broadcast({ type: "node:busy", graphId, nodeId, busy: false });
      } else {
        counts.set(nodeId, cur - 1);
      }
    }
  };

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, service: "concept-graph" });
  });

  app.get("/api/info", (_req, res) => {
    const sameDirCli = path.resolve(__dirname, "cli.js");
    const distCli = path.resolve(__dirname, "../dist/server/cli.js");
    const cliPath = fs.existsSync(sameDirCli) ? sameDirCli : distCli;
    const addr = server.address();
    const serverUrl =
      addr && typeof addr === "object"
        ? `http://127.0.0.1:${addr.port}`
        : process.env.CONCEPT_GRAPH_URL || "http://127.0.0.1:4310";
    res.json({ cliPath, dbPath, serverUrl });
  });

  app.get("/api/runners", async (_req, res) => {
    try {
      const runners = await detectRunners();
      res.json({ runners });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get("/api/runners/:id/models", async (req, res) => {
    let runner: RunnerId;
    try {
      runner = parseRunnerId(req.params.id);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }
    const refresh =
      req.query.refresh === "1" || req.query.refresh === "true";
    const baseUrl =
      typeof req.query.baseUrl === "string" ? req.query.baseUrl : undefined;
    try {
      const catalog = await discoverRunnerModels(runner, { refresh, baseUrl });
      res.json(catalog);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get("/api/graphs", (_req, res) => {
    res.json({ graphs: service.listGraphs() });
  });

  app.post("/api/graphs", (req, res) => {
    const title = String(req.body?.title || "New Concept Study Map");
    const description = String(req.body?.description || "");
    const graph = service.createGraph(title, description);
    broadcast({ type: "graphs:changed" });
    res.status(201).json({ graph });
  });

  app.patch("/api/graphs/:id", (req, res) => {
    const updated = service.updateGraph(req.params.id, {
      title: req.body?.title,
      description: req.body?.description,
    });
    if (!updated) {
      res.status(404).json({ error: "Graph not found" });
      return;
    }
    broadcast({ type: "graphs:changed" });
    broadcast({
      type: "graph:updated",
      graphId: updated.id,
      reason: "graph_updated",
    });
    res.json({ graph: updated });
  });

  app.delete("/api/graphs/:id", (req, res) => {
    const ok = service.deleteGraph(req.params.id);
    if (!ok) {
      res.status(404).json({ error: "Graph not found" });
      return;
    }
    activeBusyByGraph.delete(req.params.id);
    broadcast({ type: "graphs:changed" });
    res.json({ ok: true });
  });

  app.get("/api/graphs/:id", (req, res) => {
    const snapshot = service.getGraphSnapshot(req.params.id);
    if (!snapshot) {
      res.status(404).json({ error: "Graph not found" });
      return;
    }
    const busyMap = activeBusyByGraph.get(req.params.id);
    const busyNodeIds = busyMap
      ? Array.from(busyMap.entries())
          .filter(([, count]) => count > 0)
          .map(([id]) => id)
      : [];
    res.json({ ...snapshot, busyNodeIds });
  });

  app.patch("/api/graphs/:id/positions", (req, res) => {
    const graph = service.getGraph(req.params.id);
    if (!graph) {
      res.status(404).json({ error: "Graph not found" });
      return;
    }
    const positions = Array.isArray(req.body?.positions)
      ? req.body.positions
      : [];
    const updatedCount = service.batchUpdatePositions(req.params.id, positions);
    broadcast({
      type: "graph:updated",
      graphId: req.params.id,
      reason: "positions_updated",
    });
    res.json({ updatedCount });
  });

  app.get("/api/graphs/:id/export", (req, res) => {
    try {
      const markdown = service.exportMarkdown(req.params.id);
      if (req.query.format === "json") {
        res.json({ markdown });
      } else {
        res.type("text/markdown; charset=utf-8").send(markdown);
      }
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  app.post("/api/graphs/:id/nodes", (req, res) => {
    try {
      const result = service.createNode({
        graphId: req.params.id,
        title: String(req.body?.title || "Untitled Concept"),
        question: req.body?.question,
        summary: req.body?.summary,
        content: req.body?.content,
        status: req.body?.status,
        nodeKind: req.body?.nodeKind,
        runner: req.body?.runner,
        tags: req.body?.tags,
        posX: req.body?.posX,
        posY: req.body?.posY,
        parentIds: req.body?.parentIds,
        relation: req.body?.relation,
        edgeLabel: req.body?.edgeLabel,
        subconcepts: req.body?.subconcepts,
      });
      broadcast({
        type: "graph:updated",
        graphId: req.params.id,
        reason: "node_created",
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get("/api/nodes/:id/context", (req, res) => {
    const ctx = service.getNodeContext(req.params.id);
    if (!ctx) {
      res.status(404).json({ error: "Node not found" });
      return;
    }
    res.json(ctx);
  });

  app.get("/api/nodes/:id/context-preview", (req, res) => {
    const followUp =
      typeof req.query.followUp === "string" ? req.query.followUp : undefined;
    const compiled = service.compileNodeContext(req.params.id, {
      followUpMessage: followUp,
      mode: "preview",
    });
    if (!compiled) {
      res.status(404).json({ error: "Node not found" });
      return;
    }
    res.json(compiled.preview);
  });

  app.patch("/api/nodes/:id", (req, res) => {
    const updated = service.updateNode(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: "Node not found" });
      return;
    }
    broadcast({
      type: "graph:updated",
      graphId: updated.graphId,
      reason: "node_updated",
    });
    res.json({ node: updated });
  });

  app.delete("/api/nodes/:id", (req, res) => {
    const existing = service.getNode(req.params.id);
    if (!existing) {
      res.status(404).json({ error: "Node not found" });
      return;
    }
    const cascadeGhosts = req.query.cascadeGhosts === "true";
    const result = service.deleteNode(req.params.id, { cascadeGhosts });
    broadcast({
      type: "graph:updated",
      graphId: existing.graphId,
      reason: "node_deleted",
    });
    res.json(result);
  });

  app.post("/api/nodes/:id/branch", (req, res) => {
    try {
      const parent = service.getNode(req.params.id);
      if (!parent) {
        res.status(404).json({ error: "Parent node not found" });
        return;
      }
      const concepts = Array.isArray(req.body?.concepts)
        ? req.body.concepts
        : [];
      const result = service.branchConcepts(req.params.id, concepts);
      broadcast({
        type: "graph:updated",
        graphId: parent.graphId,
        reason: "concepts_branched",
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post("/api/nodes/:id/split", async (req, res) => {
    const node = service.getNode(req.params.id);
    if (!node) {
      res.status(404).json({ error: "Node not found" });
      return;
    }

    // Direct split from MCP or explicit payload
    if ("items" in (req.body ?? {})) {
      if (!Array.isArray(req.body.items) || req.body.items.length === 0) {
        res
          .status(400)
          .json({ error: "items must be a non-empty array when provided" });
        return;
      }
      try {
        const result = service.splitNodeFromPlan(
          node.id,
          req.body.items,
          req.body.parentSummary
        );
        broadcast({
          type: "graph:updated",
          graphId: node.graphId,
          reason: "node_split",
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
      return;
    }

    let runner: RunnerId;
    try {
      runner = parseRunnerId(req.body?.runner);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    const startContentVersion = node.contentVersion;
    setNodeBusy(node.graphId, node.id, true);
    try {
      const messages = service.getNodeMessages(node.id);
      const runRes = await runLearningPrompt({
        runner,
        model: req.body?.model,
        effort: req.body?.effort,
        baseUrl: req.body?.baseUrl,
        apiKey: req.body?.apiKey,
        systemPrompt: buildSplitSystemPrompt(),
        prompt: buildSplitPrompt(node, messages),
      });
      const parsed = parseSplitResponse(runRes.text);
      if (parsed.items.length === 0) {
        const msg = "Could not extract valid concept JSON from the agent response.";
        service.updateNode(node.id, { lastError: msg });
        broadcast({
          type: "graph:updated",
          graphId: node.graphId,
          reason: "node_error",
        });
        res.status(422).json({
          error: msg,
          raw: runRes.text.slice(0, 600),
        });
        return;
      }
      const result = service.splitNodeFromPlan(
        node.id,
        parsed.items,
        parsed.parentSummary,
        startContentVersion
      );
      service.updateNode(node.id, { lastError: "" });
      broadcast({
        type: "graph:updated",
        graphId: node.graphId,
        reason: "node_split",
      });
      res.status(201).json(result);
    } catch (err) {
      const msg = (err as Error).message;
      service.updateNode(node.id, { lastError: msg });
      broadcast({
        type: "graph:updated",
        graphId: node.graphId,
        reason: "node_error",
      });
      res.status(502).json({ error: msg });
    } finally {
      setNodeBusy(node.graphId, node.id, false);
    }
  });

  app.post("/api/graphs/:id/edges", (req, res) => {
    const sourceId = String(req.body?.sourceId || "");
    const targetId = String(req.body?.targetId || "");
    const relation: EdgeRelation = req.body?.relation || "branches";
    const label = String(req.body?.label || "");
    const contextMode = req.body?.contextMode || "summary";
    const edge = service.linkNodes(
      req.params.id,
      sourceId,
      targetId,
      relation,
      label,
      contextMode
    );
    if (!edge) {
      res.status(400).json({ error: "Invalid edge endpoints" });
      return;
    }
    broadcast({
      type: "graph:updated",
      graphId: req.params.id,
      reason: "edge_created",
    });
    res.status(201).json({ edge });
  });

  app.patch("/api/edges/:id", (req, res) => {
    const updated = service.updateEdge(req.params.id, {
      relation: req.body?.relation,
      label: req.body?.label,
      contextMode: req.body?.contextMode,
    });
    if (!updated) {
      res.status(404).json({ error: "Edge not found" });
      return;
    }
    broadcast({
      type: "graph:updated",
      graphId: updated.graphId,
      reason: "edge_updated",
    });
    res.json({ edge: updated });
  });

  app.delete("/api/edges/:id", (req, res) => {
    const existing = service.getEdge(req.params.id);
    if (!existing) {
      res.status(404).json({ error: "Edge not found" });
      return;
    }
    service.deleteEdge(req.params.id);
    broadcast({
      type: "graph:updated",
      graphId: existing.graphId,
      reason: "edge_deleted",
    });
    res.json({ ok: true });
  });

  app.delete("/api/graphs/:id/edges", (req, res) => {
    const sourceId = String(req.query.sourceId || req.body?.sourceId || "");
    const targetId = String(req.query.targetId || req.body?.targetId || "");
    if (!sourceId || !targetId) {
      res.status(400).json({ error: "sourceId and targetId are required" });
      return;
    }
    const ok = service.unlinkNodes(req.params.id, sourceId, targetId);
    if (!ok) {
      res.status(404).json({ error: "Edge not found" });
      return;
    }
    broadcast({
      type: "graph:updated",
      graphId: req.params.id,
      reason: "edge_deleted",
    });
    res.json({ ok: true });
  });

  // Create a root/child concept card and immediately ask the selected runner
  app.post("/api/graphs/:id/ask", async (req, res) => {
    const graphId = req.params.id;
    const graph = service.getGraph(graphId);
    if (!graph) {
      res.status(404).json({ error: "Graph not found" });
      return;
    }

    const question = String(req.body?.question || "").trim();
    const titleInput = String(req.body?.title || "").trim();
    if (!question && !titleInput) {
      res.status(400).json({ error: "question or title is required" });
      return;
    }

    let runner: RunnerId;
    try {
      runner = parseRunnerId(req.body?.runner);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    const parentIds: string[] = Array.isArray(req.body?.parentIds)
      ? req.body.parentIds
      : [];
    const relation: EdgeRelation = req.body?.relation || "branches";

    const initialTitle = titleInput || question.slice(0, 42);
    // Start as ghost until runner succeeds so failed attempts remain cleanly retryable
    const created = service.createNode({
      graphId,
      title: initialTitle,
      question: question || `Explain ${initialTitle}.`,
      status: "ghost",
      nodeKind: "concept",
      runner,
      parentIds,
      relation,
    });

    const node = created.node;
    const startContentVersion = node.contentVersion;
    broadcast({ type: "graph:updated", graphId, reason: "node_created" });
    setNodeBusy(graphId, node.id, true);

    try {
      const compiled = service.compileNodeContext(node.id, { mode: "expand" });
      if (!compiled) {
        res.status(404).json({ error: "Node deleted before execution" });
        return;
      }

      const runRes = await runLearningPrompt({
        runner,
        model: req.body?.model,
        effort: req.body?.effort,
        baseUrl: req.body?.baseUrl,
        apiKey: req.body?.apiKey,
        systemPrompt: buildLearnSystemPrompt(),
        prompt: compiled.prompt,
      });

      const parsed = parseLearningResponse(runRes.text);
      const outcome = service.updateNodeIfVersionMatches(
        node.id,
        startContentVersion,
        (latest) => ({
          title: titleInput ? titleInput : parsed.title || latest.title,
          summary: parsed.summary || parsed.content.slice(0, 140),
          content: parsed.content,
          status: "learning",
          runner,
          contextFingerprint: compiled.fingerprint,
          lastError: "",
        })
      );

      if (outcome.status === "missing") {
        res.status(404).json({ error: "Node was deleted during execution" });
        return;
      }
      if (outcome.status === "conflict") {
        const assistantMsg = service.addNodeMessage(
          outcome.latest.id,
          "assistant",
          `> ℹ️ **Concurrent edit detected**: The node was modified externally while the runner was running. Your note body was preserved and the new reply was saved below.\n\n${parsed.content}`,
          runner
        );
        broadcast({
          type: "graph:updated",
          graphId,
          reason: "node_conflict_preserved",
        });
        res.status(409).json({
          conflict: true,
          error:
            "Node was modified externally while running; kept your edited body and saved the new reply in Q&A.",
          assistantMsg,
        });
        return;
      }

      const spawnedGhosts =
        parsed.subconcepts.length > 0
          ? service.spawnGhostSubconcepts(node.id, parsed.subconcepts, runner)
          : [];

      broadcast({ type: "graph:updated", graphId, reason: "node_answered" });
      res.status(201).json({ node: outcome.node, spawnedGhosts });
    } catch (err) {
      const msg = (err as Error).message;
      const current = service.getNode(node.id);
      if (current) {
        service.updateNode(node.id, { lastError: msg });
      }
      broadcast({ type: "graph:updated", graphId, reason: "node_error" });
      res.status(502).json({ error: msg, nodeId: node.id });
    } finally {
      setNodeBusy(graphId, node.id, false);
    }
  });

  // Expand or regenerate an existing node using compiled ancestor context
  app.post("/api/nodes/:id/expand", async (req, res) => {
    const node = service.getNode(req.params.id);
    if (!node) {
      res.status(404).json({ error: "Node not found" });
      return;
    }

    let runner: RunnerId;
    try {
      runner = parseRunnerId(req.body?.runner);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    const startContentVersion = node.contentVersion;
    const questionOverride =
      req.body?.question && String(req.body.question).trim()
        ? String(req.body.question).trim()
        : undefined;

    setNodeBusy(node.graphId, node.id, true);

    try {
      const compiled = service.compileNodeContext(node.id, {
        questionOverride,
        mode: "expand",
      });
      if (!compiled) {
        res.status(404).json({ error: "Node not found" });
        return;
      }

      const runRes = await runLearningPrompt({
        runner,
        model: req.body?.model,
        effort: req.body?.effort,
        baseUrl: req.body?.baseUrl,
        apiKey: req.body?.apiKey,
        systemPrompt: buildLearnSystemPrompt(),
        prompt: compiled.prompt,
      });

      const parsed = parseLearningResponse(runRes.text);
      const outcome = service.updateNodeIfVersionMatches(
        node.id,
        startContentVersion,
        (latest) => ({
          question: questionOverride ?? latest.question,
          summary: parsed.summary || parsed.content.slice(0, 140),
          previousContent: latest.content || latest.previousContent,
          content: parsed.content,
          status: "learning",
          runner,
          contextFingerprint: compiled.fingerprint,
          lastError: "",
        })
      );

      if (outcome.status === "missing") {
        res.status(404).json({ error: "Node was deleted during execution" });
        return;
      }

      if (outcome.status === "conflict") {
        // External edit happened while runner was running -> preserve latest.content and append runner output to messages
        const assistantMsg = service.addNodeMessage(
          outcome.latest.id,
          "assistant",
          `> ℹ️ **Concurrent edit detected**: The node was modified externally while the runner was running. Your note body was preserved and the new reply was saved below.\n\n${parsed.content}`,
          runner
        );
        broadcast({
          type: "graph:updated",
          graphId: outcome.latest.graphId,
          reason: "node_conflict_preserved",
        });
        res.status(409).json({
          conflict: true,
          error:
            "Node was modified externally while running; kept your edited body and saved the new reply in Q&A.",
          assistantMsg,
        });
        return;
      }

      const spawnedGhosts =
        parsed.subconcepts.length > 0
          ? service.spawnGhostSubconcepts(node.id, parsed.subconcepts, runner)
          : [];

      broadcast({
        type: "graph:updated",
        graphId: node.graphId,
        reason: "node_expanded",
      });
      res.json({ node: outcome.node, spawnedGhosts });
    } catch (err) {
      const msg = (err as Error).message;
      service.updateNode(node.id, { lastError: msg });
      broadcast({
        type: "graph:updated",
        graphId: node.graphId,
        reason: "node_error",
      });
      res.status(502).json({ error: msg });
    } finally {
      setNodeBusy(node.graphId, node.id, false);
    }
  });

  // Follow-up chat inside a specific node
  app.post("/api/nodes/:id/chat", async (req, res) => {
    const node = service.getNode(req.params.id);
    if (!node) {
      res.status(404).json({ error: "Node not found" });
      return;
    }
    const message = String(req.body?.message || "").trim();
    if (!message) {
      res.status(400).json({ error: "message is required" });
      return;
    }

    let runner: RunnerId;
    try {
      runner = parseRunnerId(req.body?.runner);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    const compiledBeforeMsg = service.compileNodeContext(node.id, {
      followUpMessage: message,
    });
    if (!compiledBeforeMsg) {
      res.status(404).json({ error: "Node not found" });
      return;
    }

    const userMsg = service.addNodeMessage(node.id, "user", message, runner);
    broadcast({
      type: "graph:updated",
      graphId: node.graphId,
      reason: "message_added",
    });
    setNodeBusy(node.graphId, node.id, true);

    try {
      const runRes = await runLearningPrompt({
        runner,
        model: req.body?.model,
        effort: req.body?.effort,
        baseUrl: req.body?.baseUrl,
        apiKey: req.body?.apiKey,
        systemPrompt: buildLearnSystemPrompt(),
        prompt: compiledBeforeMsg.prompt,
      });

      const parsed = parseLearningResponse(runRes.text);
      const assistantMsg = service.addNodeMessage(
        node.id,
        "assistant",
        parsed.content,
        runner
      );
      service.updateNode(node.id, { lastError: "" });
      const spawnedGhosts =
        parsed.subconcepts.length > 0
          ? service.spawnGhostSubconcepts(node.id, parsed.subconcepts, runner)
          : [];

      broadcast({
        type: "graph:updated",
        graphId: node.graphId,
        reason: "chat_replied",
      });
      res.json({ userMsg, assistantMsg, spawnedGhosts });
    } catch (err) {
      const msg = (err as Error).message;
      service.updateNode(node.id, { lastError: msg });
      broadcast({
        type: "graph:updated",
        graphId: node.graphId,
        reason: "node_error",
      });
      res.status(502).json({ error: msg });
    } finally {
      setNodeBusy(node.graphId, node.id, false);
    }
  });

  // Merge 2+ selected nodes into one unified summary node
  app.post("/api/graphs/:id/merge", async (req, res) => {
    const graphId = req.params.id;
    const nodeIds: string[] = Array.isArray(req.body?.nodeIds)
      ? req.body.nodeIds.map(String)
      : [];
    if (nodeIds.length < 2) {
      res.status(400).json({ error: "Select at least 2 nodes to merge" });
      return;
    }

    let runner: RunnerId;
    try {
      runner = parseRunnerId(req.body?.runner);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    const targets = nodeIds
      .map((id) => service.getNode(id))
      .filter(
        (n): n is NonNullable<typeof n> =>
          Boolean(n) && n!.graphId === graphId
      );
    if (targets.length < 2) {
      res.status(400).json({ error: "Valid target nodes not found" });
      return;
    }

    try {
      const runRes = await runLearningPrompt({
        runner,
        model: req.body?.model,
        effort: req.body?.effort,
        baseUrl: req.body?.baseUrl,
        apiKey: req.body?.apiKey,
        systemPrompt: buildMergeSystemPrompt(),
        prompt: buildMergePrompt(targets),
      });
      const parsed = parseLearningResponse(runRes.text);
      const created = service.createNode({
        graphId,
        title:
          parsed.title ||
          `Summary: ${targets.map((t) => t.title).slice(0, 2).join(" + ")}`,
        question: `How do ${targets.map((t) => t.title).join(", ")} relate and compare?`,
        summary: parsed.summary || parsed.content.slice(0, 140),
        content: parsed.content,
        status: "learning",
        nodeKind: "summary",
        runner,
        parentIds: targets.map((t) => t.id),
        relation: "merges",
        subconcepts: parsed.subconcepts,
      });

      broadcast({
        type: "graph:updated",
        graphId,
        reason: "nodes_merged",
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  // JSON error handler for rejected CORS or invalid JSON
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err.message.includes("CORS")) {
        res.status(403).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: err.message });
    }
  );

  const webDist = resolveWebDistDir();
  if (webDist) {
    app.use(express.static(webDist));
    app.get(/^\/(?!api|ws).*/, (_req, res) => {
      res.sendFile(path.join(webDist, "index.html"));
    });
  }

  return {
    app,
    server,
    wss,
    db,
    service,
    broadcast,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) {
          client.close();
        }
        wss.close(() => {
          server.close(() => {
            db.close();
            resolve();
          });
        });
      }),
  };
}
