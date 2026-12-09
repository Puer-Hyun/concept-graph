import test from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../dist/server/db.js";
import {
  GraphService,
  parseLearningResponse,
  parseSplitResponse,
} from "../dist/server/graph-service.js";
import {
  buildFollowUpPrompt,
  buildLearnSystemPrompt,
  buildMergeSystemPrompt,
  buildSplitSystemPrompt,
} from "../dist/server/prompts.js";

test("GraphService: CRUD, ancestor isolation, cycle safety, split, export", () => {
  process.env.CONCEPT_GRAPH_NO_SEED = "1";
  const db = openDatabase(":memory:");
  const service = new GraphService(db);

  const g = service.createGraph("RPC Study", "Learning RPC fundamentals");
  assert.equal(service.listGraphs().length, 1);

  const root = service.createNode({
    graphId: g.id,
    title: "Unary Execute",
    summary: "Single request and response",
    content: "Basic RPC call",
    status: "learning",
    subconcepts: [
      {
        title: "HTTP/2",
        question: "Why HTTP/2?",
        relation: "prerequisite",
      },
      {
        title: "http/2", // duplicate normalized title -> should dedup
        question: "Dup",
        relation: "branches",
      },
    ],
  });

  assert.equal(root.spawnedGhosts.length, 1);
  const http2Node = root.spawnedGhosts[0];
  assert.equal(http2Node.status, "ghost");

  const branchRes = service.branchConcepts(root.node.id, [
    {
      title: "Protobuf",
      summary: "Binary serialization",
      content: "Compact wire format",
      relation: "explains",
    },
    {
      title: "Streaming RPC",
      summary: "Multi-message RPC",
      content: "Server/Client/Bidi streaming",
      relation: "branches",
    },
  ]);
  assert.equal(branchRes.created.length, 2);
  const protoNode = branchRes.created[0];
  const streamNode = branchRes.created[1];

  // Add a child under Streaming RPC and check ancestor isolation (Protobuf must NOT appear)
  const sseNode = service.createNode({
    graphId: g.id,
    title: "SSE vs gRPC",
    content: "Browser streaming comparison",
    parentIds: [streamNode.id],
    relation: "compares",
  }).node;

  const ancestors = service.getAncestorContext(sseNode.id);
  const ancestorTitles = ancestors.map((a) => a.title);
  assert.deepEqual(ancestorTitles, [
    "Unary Execute",
    "Streaming RPC",
    "SSE vs gRPC",
  ]);
  assert.ok(!ancestorTitles.includes(protoNode.title));

  // Cycle safety: link sseNode back to root and verify getAncestorContext terminates
  service.linkNodes(g.id, sseNode.id, root.node.id, "branches");
  const cyclicAncestors = service.getAncestorContext(sseNode.id);
  assert.ok(cyclicAncestors.length >= 3);

  // Split node
  const splitRes = service.splitNodeFromPlan(
    streamNode.id,
    [
      { title: "Server Streaming", summary: "1 -> N", content: "Details" },
      { title: "Client Streaming", summary: "N -> 1", content: "Details" },
    ],
    "Three streaming modes"
  );
  assert.equal(splitRes.children.length, 2);
  assert.equal(splitRes.parent.summary, "Three streaming modes");

  // Export Markdown
  const md = service.exportMarkdown(g.id);
  assert.ok(md.includes("# RPC Study"));
  assert.ok(md.includes("```mermaid"));
  assert.ok(md.includes("[[Unary Execute]]"));
  assert.ok(md.includes("[[Server Streaming]]"));

  db.close();
});

test("parseLearningResponse preserves inline JSON examples and parses trailing concept-graph-meta", () => {
  const withJsonExample = `### API 페이로드 예시

요청 바디는 아래와 같습니다:

\`\`\`json
{
  "request": "unary",
  "payload": { "id": 42 }
}
\`\`\`

이처럼 단일 JSON 요청을 보낸 뒤 응답을 받습니다.

\`\`\`concept-graph-meta
{
  "title": "JSON RPC 예시",
  "summary": "요청-응답 구조",
  "subconcepts": [
    { "title": "HPACK 압축", "question": "어떻게 압축하나요?", "relation": "prerequisite" },
    { "title": "gRPC Status Codes", "question": "에러 코드는?", "relation": "branches" }
  ]
}
\`\`\``;

  const parsed = parseLearningResponse(withJsonExample);
  assert.equal(parsed.title, "JSON RPC 예시");
  assert.equal(parsed.subconcepts.length, 2);
  assert.ok(parsed.content.includes('"payload": { "id": 42 }'));
  assert.ok(!parsed.content.includes("concept-graph-meta"));

  const plain = "그냥 일반 마크다운 답변입니다.";
  const parsedPlain = parseLearningResponse(plain);
  assert.equal(parsedPlain.content, plain);
  assert.equal(parsedPlain.subconcepts.length, 0);

  const broken = `설명
\`\`\`concept-graph-meta
{ bad json,,,
\`\`\``;
  const parsedBroken = parseLearningResponse(broken);
  assert.equal(parsedBroken.subconcepts.length, 0);
  assert.ok(parsedBroken.content.includes("설명"));
});

test("splitNodeFromPlan rolls back atomically on invalid item and updates ghost promotion edge relation", () => {
  process.env.CONCEPT_GRAPH_NO_SEED = "1";
  const db = openDatabase(":memory:");
  const service = new GraphService(db);

  const g = service.createGraph("Tx & Promotion");
  const root = service.createNode({
    graphId: g.id,
    title: "Parent",
    summary: "Original summary",
    content: "Original content",
    subconcepts: [{ title: "Child Ghost", relation: "branches" }],
  });
  const ghost = root.spawnedGhosts[0];

  // Atomic rollback check: second item has non-string summary -> must fail and roll back parentSummary & first item
  assert.throws(() => {
    service.splitNodeFromPlan(
      root.node.id,
      [
        { title: "Valid First", summary: "ok", content: "body" },
        { title: "Invalid Second", summary: 12345 },
      ],
      "Modified summary should rollback"
    );
  });

  const afterFailParent = service.getNode(root.node.id);
  assert.equal(afterFailParent.summary, "Original summary");
  const snapAfterFail = service.getGraphSnapshot(g.id);
  assert.equal(snapAfterFail.nodes.length, 2); // only Parent + Child Ghost

  // Ghost promotion via splitNodeFromPlan should update edge relation from 'branches' to 'splits'
  const promoted = service.splitNodeFromPlan(root.node.id, [
    {
      title: "Child Ghost",
      summary: "Filled summary",
      content: "Filled body",
      relation: "splits",
    },
  ]);
  assert.equal(promoted.children[0].id, ghost.id);
  assert.equal(promoted.children[0].status, "learning");
  assert.equal(promoted.edges[0].relation, "splits");

  db.close();
});

test("edge.contextMode (summary/full/exclude), contentVersion isolation on position drag, and stale detection", () => {
  process.env.CONCEPT_GRAPH_NO_SEED = "1";
  const db = openDatabase(":memory:");
  const service = new GraphService(db);

  const g = service.createGraph("Context & Stale");
  const p = service.createNode({
    graphId: g.id,
    title: "gRPC",
    summary: "Short summary",
    content: "FULL_PARENT_SECRET_DETAIL",
    status: "learning",
  }).node;
  const c = service.createNode({
    graphId: g.id,
    title: "Child Topic",
    question: "Explain child",
    content: "Child answer",
    parentIds: [p.id],
    relation: "explains",
  }).node;

  const snapBefore = service.getGraphSnapshot(g.id);
  const edge = snapBefore.edges[0];

  // Default mode is summary -> full body not injected when summary exists
  const compiledSummary = service.compileNodeContext(c.id);
  assert.ok(compiledSummary.prompt.includes("Short summary"));
  assert.ok(!compiledSummary.prompt.includes("FULL_PARENT_SECRET_DETAIL"));

  // Record fingerprint on child, then verify drag/batchUpdatePositions does NOT bump contentVersion or mark stale
  service.updateNode(c.id, { contextFingerprint: compiledSummary.fingerprint });
  const pVersionBeforeDrag = service.getNode(p.id).contentVersion;
  service.batchUpdatePositions(g.id, [{ id: p.id, posX: 123, posY: 456 }]);
  assert.equal(service.getNode(p.id).contentVersion, pVersionBeforeDrag);
  const cAfterDrag = service.getNodeContext(c.id).node;
  assert.equal(cAfterDrag.isStale, false);

  // Switch edge to 'full' -> prompt includes full content & child becomes stale relative to old summary fingerprint
  service.updateEdge(edge.id, { contextMode: "full" });
  const compiledFull = service.compileNodeContext(c.id);
  assert.ok(compiledFull.prompt.includes("FULL_PARENT_SECRET_DETAIL"));
  assert.equal(service.getNodeContext(c.id).node.isStale, true);

  // Switch edge to 'exclude' -> ancestor excluded completely
  service.updateEdge(edge.id, { contextMode: "exclude" });
  const compiledExcluded = service.compileNodeContext(c.id);
  assert.equal(compiledExcluded.preview.ancestorCount, 0);
  assert.ok(!compiledExcluded.prompt.includes("Short summary"));

  db.close();
});

test("parseSplitResponse extracts split items", () => {
  const raw = `\`\`\`json
{
  "parentSummary": "요약",
  "items": [
    { "title": "개념 A", "summary": "A 요약", "content": "A 본문", "relation": "splits" },
    { "title": "개념 B", "summary": "B 요약", "content": "B 본문" }
  ]
}
\`\`\``;
  const parsed = parseSplitResponse(raw);
  assert.equal(parsed.parentSummary, "요약");
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].title, "개념 A");
});

test("Regression: expand prompt ignores chat preview placeholder, fingerprint tracks actual prompt text, json example preserved, version guard works", () => {
  process.env.CONCEPT_GRAPH_NO_SEED = "1";
  const db = openDatabase(":memory:");
  const service = new GraphService(db);

  const g = service.createGraph("Regressions");
  const p = service.createNode({
    graphId: g.id,
    title: "Parent No Summary",
    summary: "",
    content: "First 200 chars of parent content",
    status: "learning",
  }).node;
  const c = service.createNode({
    graphId: g.id,
    title: "Child With Messages",
    question: "Original child question?",
    content: "Existing answer",
    parentIds: [p.id],
    relation: "branches",
  }).node;

  service.addNodeMessage(c.id, "user", "Follow up Q", "pi");
  service.addNodeMessage(c.id, "assistant", "Follow up A", "pi");

  // 1) mode:'expand' must use original question and NOT preview placeholder text
  const expandCompiled = service.compileNodeContext(c.id, { mode: "expand" });
  assert.ok(expandCompiled.prompt.includes("Original child question?"));
  assert.ok(!expandCompiled.prompt.includes("Context included on your next follow-up question"));

  // 2) Fingerprint must detect parent content edit when parent summary is empty
  service.updateNode(c.id, { contextFingerprint: expandCompiled.fingerprint });
  assert.equal(service.getNodeContext(c.id).node.isStale, false);
  service.updateNode(p.id, { content: "Updated parent content" });
  assert.equal(service.getNodeContext(c.id).node.isStale, true);

  // 3) Trailing ```json example with only { "title": "ex" } (no subconcepts) must NOT be stripped
  const trailingExample = `Here is a JSON payload example:\n\n\`\`\`json\n{"title": "example"}\n\`\`\``;
  const parsed = parseLearningResponse(trailingExample);
  assert.equal(parsed.content, trailingExample);
  assert.equal(parsed.subconcepts.length, 0);

  // 4) updateNodeIfVersionMatches detects conflict and preserves mastered status
  const v = service.getNode(c.id).contentVersion;
  service.updateNode(c.id, { status: "mastered" });
  const okOutcome = service.updateNodeIfVersionMatches(c.id, v, () => ({
    content: "Regenerated content",
    status: "learning",
  }));
  assert.equal(okOutcome.status, "updated");
  assert.equal(okOutcome.node.status, "mastered");

  const conflictOutcome = service.updateNodeIfVersionMatches(c.id, v, () => ({
    content: "Should not overwrite",
  }));
  assert.equal(conflictOutcome.status, "conflict");

  // 5) splitNodeFromPlan respects expectedParentVersion & protects manually edited ghost child
  const editedChild = service.createNode({
    graphId: g.id,
    title: "Edited Ghost",
    status: "ghost",
    parentIds: [p.id],
    relation: "branches",
  }).node;
  service.updateNode(editedChild.id, { content: "Manual child notes" });
  const parentOldVer = service.getNode(p.id).contentVersion;
  service.updateNode(p.id, { summary: "Edited parent summary" });

  const splitProtected = service.splitNodeFromPlan(
    p.id,
    [{ title: "Edited Ghost", summary: "Runner summary", content: "Runner overwrite attempt" }],
    "Runner parent summary",
    parentOldVer
  );
  assert.equal(splitProtected.parent.summary, "Edited parent summary");
  assert.equal(splitProtected.children[0].content, "Manual child notes");

  // 6) spawnGhostSubconcepts uses runnerOverride instead of parent's 'seed' runner
  const spawned = service.spawnGhostSubconcepts(
    p.id,
    [{ title: "Override Runner Ghost", question: "Q?", relation: "branches" }],
    "codex"
  );
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].runner, "codex");

  db.close();
});

test("Prompt builders enforce strict Korean/English language hygiene without Hanzi leakage", () => {
  const learnSys = buildLearnSystemPrompt();
  const splitSys = buildSplitSystemPrompt();
  const mergeSys = buildMergeSystemPrompt();
  const followUp = buildFollowUpPrompt(
    {
      id: "n1",
      graphId: "g1",
      title: "HTTP/2 멀티플렉싱",
      question: "설명해 주세요",
      summary: "요약",
      content: "본문",
      status: "learning",
      posX: 0,
      posY: 0,
      runner: "pi",
      previousContent: "",
      previousSummary: "",
      contentVersion: 1,
      contextFingerprint: "",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    [],
    [],
    "조금 더 쉽게 설명해줘"
  );

  for (const sys of [learnSys, splitSys, mergeSys]) {
    assert.ok(sys.includes("Hangul"));
    assert.ok(sys.includes("Hanzi/Hanja"));
    assert.ok(sys.includes("English"));
  }
  assert.ok(followUp.prompt.includes("Hangul and English technical terms only"));
  assert.ok(followUp.prompt.includes("never mix in Chinese characters"));
});
