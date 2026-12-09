import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { WebSocket } from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createAppServer } from "../dist/server/app.js";

test("HTTP + WebSocket + stdio MCP end-to-end live sync, new tools, CORS & runner validation", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-test-"));
  const dbPath = path.join(tmpDir, `${crypto.randomUUID()}.db`);
  process.env.CONCEPT_GRAPH_NO_SEED = "1";

  const handle = createAppServer({ dbPath });
  await new Promise((resolve) => handle.server.listen(0, "127.0.0.1", resolve));
  const addr = handle.server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Security check: CORS blocks non-local origins & invalid runner returns 400
  const corsBlocked = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: "https://evil.example.com" },
  });
  assert.equal(corsBlocked.status, 403);

  const invalidRunnerRes = await fetch(`${baseUrl}/api/graphs/nonexistent/merge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nodeIds: ["a", "b"], runner: "/bin/sh" }),
  });
  assert.equal(invalidRunnerRes.status, 400);

  // Connect WebSocket client
  const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
  const wsEvents = [];
  await new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
  });
  ws.on("message", (buf) => {
    wsEvents.push(JSON.parse(buf.toString("utf8")));
  });

  // Spawn stdio MCP client pointing to our running HTTP server
  const cliPath = path.resolve("dist/server/cli.js");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cliPath, "mcp"],
    env: {
      ...process.env,
      CONCEPT_GRAPH_URL: baseUrl,
      CONCEPT_GRAPH_DB: dbPath,
      CONCEPT_GRAPH_NO_SEED: "1",
    },
  });
  const mcpClient = new Client(
    { name: "concept-graph-test", version: "0.2.0" },
    { capabilities: {} }
  );

  try {
    await mcpClient.connect(transport);
    const toolsList = await mcpClient.listTools();
    const toolNames = toolsList.tools.map((t) => t.name);
    for (const expected of [
      "list_graphs",
      "create_graph",
      "get_graph",
      "get_node_context",
      "preview_node_context",
      "create_node",
      "update_node",
      "branch_concepts",
      "split_node",
      "link_nodes",
      "unlink_nodes",
      "set_edge_context_mode",
      "delete_node",
      "export_markdown",
    ]) {
      assert.ok(toolNames.includes(expected), `missing MCP tool: ${expected}`);
    }

    const createGraphRes = await mcpClient.callTool({
      name: "create_graph",
      arguments: { title: "MCP Live Test Map", description: "Integration test" },
    });
    const { graph } = JSON.parse(createGraphRes.content[0].text);
    assert.equal(graph.title, "MCP Live Test Map");

    const createNodeRes = await mcpClient.callTool({
      name: "create_node",
      arguments: {
        graphId: graph.id,
        title: "Concept A",
        summary: "Root summary",
        content: "Body A full detail",
        runner: "claude",
        subconcepts: [{ title: "Ghost B", relation: "branches" }],
      },
    });
    const createdNodePayload = JSON.parse(createNodeRes.content[0].text);
    assert.equal(createdNodePayload.node.title, "Concept A");
    assert.equal(createdNodePayload.spawnedGhosts.length, 1);

    const branchOut = await mcpClient.callTool({
      name: "branch_concepts",
      arguments: {
        parentNodeId: createdNodePayload.node.id,
        concepts: [
          { title: "Concept C", content: "Body C", relation: "explains" },
          { title: "Concept D", content: "Body D", relation: "compares" },
        ],
      },
    });
    const branchPayload = JSON.parse(branchOut.content[0].text);
    const edgeToC = branchPayload.edges[0];
    const nodeC = branchPayload.created[0];

    // Switch edge context mode to 'full' and inspect preview_node_context
    await mcpClient.callTool({
      name: "set_edge_context_mode",
      arguments: { edgeId: edgeToC.id, contextMode: "full" },
    });
    const previewRes = await mcpClient.callTool({
      name: "preview_node_context",
      arguments: { nodeId: nodeC.id },
    });
    const preview = JSON.parse(previewRes.content[0].text);
    assert.equal(preview.ancestorCount, 1);
    assert.equal(preview.items[0].mode, "full");
    assert.ok(preview.promptPreview.includes("Body A full detail"));

    // Unlink edge while keeping nodes
    await mcpClient.callTool({
      name: "unlink_nodes",
      arguments: { edgeId: edgeToC.id },
    });
    const previewAfterUnlink = JSON.parse(
      (
        await mcpClient.callTool({
          name: "preview_node_context",
          arguments: { nodeId: nodeC.id },
        })
      ).content[0].text
    );
    assert.equal(previewAfterUnlink.ancestorCount, 0);

    await mcpClient.callTool({
      name: "split_node",
      arguments: {
        nodeId: createdNodePayload.node.id,
        items: [{ title: "Sub A1", summary: "s1", content: "c1" }],
      },
    });

    const exportRes = await mcpClient.callTool({
      name: "export_markdown",
      arguments: { graphId: graph.id },
    });
    assert.ok(exportRes.content[0].text.includes("[[Concept C]]"));

    // Give WS message queue a tick to flush
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(
      wsEvents.some((e) => e.type === "graphs:changed"),
      "Expected graphs:changed WS broadcast"
    );
    assert.ok(
      wsEvents.some(
        (e) => e.type === "graph:updated" && e.graphId === graph.id
      ),
      "Expected graph:updated WS broadcast"
    );
  } finally {
    await mcpClient.close();
    ws.close();
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("MCP bridge does NOT double-write to SQLite when HTTP server times out", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-timeout-"));
  const dbPath = path.join(tmpDir, "timeout.db");
  process.env.CONCEPT_GRAPH_NO_SEED = "1";

  // Mock slow HTTP server that hangs longer than CONCEPT_GRAPH_BRIDGE_TIMEOUT_MS
  const slowServer = http.createServer((_req, _res) => {
    // intentionally never respond before client timeout
  });
  await new Promise((resolve) => slowServer.listen(0, "127.0.0.1", resolve));
  const addr = slowServer.address();

  const cliPath = path.resolve("dist/server/cli.js");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cliPath, "mcp"],
    env: {
      ...process.env,
      CONCEPT_GRAPH_URL: `http://127.0.0.1:${addr.port}`,
      CONCEPT_GRAPH_DB: dbPath,
      CONCEPT_GRAPH_NO_SEED: "1",
      CONCEPT_GRAPH_BRIDGE_TIMEOUT_MS: "250",
    },
  });
  const mcpClient = new Client(
    { name: "concept-graph-timeout-test", version: "0.2.0" },
    { capabilities: {} }
  );

  try {
    await mcpClient.connect(transport);
    const res = await mcpClient.callTool({
      name: "create_graph",
      arguments: { title: "Should Not Double Write" },
    });
    assert.equal(res.isError, true);
    assert.ok(res.content[0].text.includes("timed out"));
    // Verify SQLite DB file was NOT written by fallback
    assert.equal(fs.existsSync(dbPath), false);
  } finally {
    await mcpClient.close();
    await new Promise((resolve) => slowServer.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
