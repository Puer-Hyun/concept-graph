import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export function resolveDbPath(customPath?: string): string {
  return (
    customPath ||
    process.env.CONCEPT_GRAPH_DB ||
    path.join(os.homedir(), ".concept-graph", "concept-graph.db")
  );
}

function ensureColumn(
  db: DatabaseSync,
  table: string,
  column: string,
  definition: string
): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function openDatabase(customPath?: string): DatabaseSync {
  const dbPath = resolveDbPath(customPath);
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS graphs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      graph_id TEXT NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      question TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'learning',
      node_kind TEXT NOT NULL DEFAULT 'concept',
      runner TEXT NOT NULL DEFAULT 'manual',
      tags TEXT NOT NULL DEFAULT '[]',
      pos_x REAL,
      pos_y REAL,
      content_version INTEGER NOT NULL DEFAULT 1,
      context_fingerprint TEXT NOT NULL DEFAULT '',
      previous_content TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS edges (
      id TEXT PRIMARY KEY,
      graph_id TEXT NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      target_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      relation TEXT NOT NULL DEFAULT 'branches',
      label TEXT NOT NULL DEFAULT '',
      context_mode TEXT NOT NULL DEFAULT 'summary',
      created_at TEXT NOT NULL,
      UNIQUE(graph_id, source_id, target_id)
    );

    CREATE TABLE IF NOT EXISTS node_messages (
      id TEXT PRIMARY KEY,
      node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      runner TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_nodes_graph ON nodes(graph_id);
    CREATE INDEX IF NOT EXISTS idx_edges_graph ON edges(graph_id);
    CREATE INDEX IF NOT EXISTS idx_edges_source ON edges(source_id);
    CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id);
    CREATE INDEX IF NOT EXISTS idx_messages_node ON node_messages(node_id);
  `);

  // Idempotent column migrations for existing DBs
  ensureColumn(db, "nodes", "content_version", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "nodes", "context_fingerprint", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "nodes", "previous_content", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "nodes", "last_error", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "edges", "context_mode", "TEXT NOT NULL DEFAULT 'summary'");

  if (process.env.CONCEPT_GRAPH_NO_SEED !== "1") {
    seedDemoGraphIfEmpty(db);
  }

  return db;
}

export function seedDemoGraphIfEmpty(db: DatabaseSync): void {
  const row = db.prepare("SELECT COUNT(*) as count FROM graphs").get() as {
    count: number;
  };
  if (row.count > 0) return;

  const now = new Date().toISOString();
  const graphId = `g_${crypto.randomUUID().slice(0, 8)}`;

  db.prepare(
    `INSERT INTO graphs (id, title, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    graphId,
    "gRPC & Unary Execute Study Map",
    "Example non-linear learning graph where follow-up concepts branch without polluting sibling context. Click any dashed (unexplored) card to expand and study it.",
    now,
    now
  );

  const insertNode = db.prepare(
    `INSERT INTO nodes (id, graph_id, title, question, summary, content, status, node_kind, runner, tags, pos_x, pos_y, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const nRoot = "n_unary_root";
  const nGrpc = "n_grpc_layer";
  const nStream = "n_streaming_rpc";
  const nHttp2 = "n_http2_mux";
  const nProto = "n_protobuf";
  const nSse = "n_sse_compare";
  const nGraphql = "n_graphql_sub";

  insertNode.run(
    nRoot,
    graphId,
    "Unary Execute",
    "What does Unary Execute mean, and how does it relate to gRPC and streaming RPC?",
    "The simplest gRPC call pattern: one request followed by one response.",
    `### What is Unary Execute?

gRPC classifies RPC calls into 4 patterns. **Unary (unary-unary)** is the foundational **"1 request → 1 response"** pattern.

| Pattern | Flow | Analogy |
| --- | --- | --- |
| **Unary (unary-unary)** | 1 request → 1 response, done | Standard HTTP request/response |
| **Server streaming** | 1 request → N responses | File or log stream download |
| **Client streaming** | N requests → 1 response | Chunked file upload |
| **Bidirectional streaming** | N requests ↔ N responses | Real-time chat |

So **Unary Execute** simply means *"a single request-response RPC invocation that completes with one reply"*.

> Click any **dashed (unexplored) Ghost card** on the right and hit **✨ Explore & Learn** to branch cleanly using only this node's ancestor context.`,
    "learning",
    "concept",
    "seed",
    JSON.stringify(["gRPC", "RPC", "networking"]),
    null,
    null,
    now,
    now
  );

  insertNode.run(
    nGrpc,
    graphId,
    "gRPC Protocol Layers",
    "At what layer does gRPC differ from Unary and Streaming RPC?",
    "gRPC is the transport/serialization framework (HTTP/2 + Protobuf); Unary/Streaming are call patterns on top of it.",
    `### Layer Separation

\`gRPC\` and \`Unary / Streaming\` are not competing concepts — they operate at **different layers**:

- **gRPC**: The transport framework (\`HTTP/2\` + \`Protobuf\` serialization + \`.proto\` service definitions)
- **Unary / Streaming**: The **call patterns** running on top of that framework

All four call patterns (Unary + 3 Streaming modes) live inside gRPC.`,
    "learning",
    "concept",
    "seed",
    JSON.stringify(["architecture", "gRPC"]),
    null,
    null,
    now,
    now
  );

  insertNode.run(
    nStream,
    graphId,
    "Streaming RPC (3 Modes)",
    "When should you use Server, Client, or Bidirectional Streaming RPC?",
    "Three continuous HTTP/2 frame streaming patterns beyond single request/response.",
    `### 3 Streaming RPC Modes

1. **Server Streaming**: Client sends 1 request → server streams multiple responses (e.g. LLM token streaming, live feeds)
2. **Client Streaming**: Client streams multiple chunks → server sends 1 summary response (e.g. large uploads, telemetry)
3. **Bidirectional Streaming**: Both sides read and write independent streams concurrently (e.g. voice recognition, collaborative editing)`,
    "learning",
    "concept",
    "seed",
    JSON.stringify(["streaming", "RPC"]),
    null,
    null,
    now,
    now
  );

  insertNode.run(
    nHttp2,
    graphId,
    "HTTP/2 Multiplexing",
    "Why does gRPC require HTTP/2 multiplexing and HPACK header compression instead of HTTP/1.1?",
    "How HTTP/2 interleaves multiple concurrent streams over a single TCP connection.",
    "",
    "ghost",
    "concept",
    "seed",
    JSON.stringify(["HTTP/2", "fundamentals"]),
    null,
    null,
    now,
    now
  );

  insertNode.run(
    nProto,
    graphId,
    "Protobuf Serialization",
    "How does Protocol Buffers encode binary payloads and enforce backward-compatible schemas vs JSON?",
    "Field-numbered Tag-Length-Value wire encoding and schema evolution rules.",
    "",
    "ghost",
    "concept",
    "seed",
    JSON.stringify(["Protobuf", "serialization"]),
    null,
    null,
    now,
    now
  );

  insertNode.run(
    nSse,
    graphId,
    "Server Streaming vs SSE",
    "For browser-based LLM streaming, how does gRPC Server Streaming compare to HTTP SSE (Server-Sent Events)?",
    "gRPC-Web requirements, text vs binary framing, and browser compatibility trade-offs.",
    "",
    "ghost",
    "concept",
    "seed",
    JSON.stringify(["SSE", "comparison"]),
    null,
    null,
    now,
    now
  );

  insertNode.run(
    nGraphql,
    graphId,
    "GraphQL Subscriptions",
    "How do GraphQL Subscriptions compare to gRPC Streaming RPC in design and transport?",
    "PubSub over WebSocket/SSE vs typed HTTP/2 RPC streams.",
    "",
    "ghost",
    "concept",
    "seed",
    JSON.stringify(["GraphQL", "comparison"]),
    null,
    null,
    now,
    now
  );

  const insertEdge = db.prepare(
    `INSERT INTO edges (id, graph_id, source_id, target_id, relation, label, context_mode, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertEdge.run("e_1", graphId, nRoot, nGrpc, "explains", "layering", "summary", now);
  insertEdge.run("e_2", graphId, nRoot, nStream, "branches", "streaming", "summary", now);
  insertEdge.run("e_3", graphId, nGrpc, nHttp2, "prerequisite", "transport", "summary", now);
  insertEdge.run("e_4", graphId, nGrpc, nProto, "prerequisite", "encoding", "summary", now);
  insertEdge.run("e_5", graphId, nStream, nSse, "compares", "browser alt", "summary", now);
  insertEdge.run("e_6", graphId, nStream, nGraphql, "compares", "other paradigm", "summary", now);
}
