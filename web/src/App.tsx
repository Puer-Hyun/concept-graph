import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  applyNodeChanges,
  type Connection,
  type Edge,
  type NodeChange,
  type OnSelectionChangeParams,
} from "@xyflow/react";
import { GitMerge, Link2, Loader2, Unlink } from "lucide-react";
import type {
  EdgeContextMode,
  EdgeRelation,
  GraphRecord,
  GraphSnapshot,
  NodeStatus,
  RunnerId,
  RunnerInfo,
  RunnerModelsResponse,
  RunnerOptions,
} from "@shared/types";
import { api, useGraphSync } from "./api";
import {
  collectAncestorIds,
  computePositions,
  type LayoutDirection,
} from "./layout";
import { ConceptNode, type ConceptFlowNode } from "./components/ConceptNode";
import { TopBar } from "./components/TopBar";
import { NodeDrawer } from "./components/NodeDrawer";
import { AskModal } from "./components/AskModal";
import { McpModal } from "./components/McpModal";

const RUNNER_PREFS_KEY = "concept-graph:runner-prefs-v3";
const LEGACY_RUNNER_PREFS_KEY = "concept-graph:runner-prefs-v2";
const DEFAULT_RUNNER: RunnerId = "agy";
const DEFAULT_AGY_MODEL = "gemini-4-hydrogen-medium";
const AUTO_TIDY_KEY = "concept-graph:auto-tidy";

function loadAutoTidy(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_TIDY_KEY);
    if (raw === "false") return false;
  } catch {
    // ignore
  }
  return true;
}

interface RunnerPrefs {
  activeRunner: RunnerId;
  byRunner: Partial<
    Record<
      RunnerId,
      { model?: string; effort?: string; baseUrl?: string; apiKey?: string }
    >
  >;
}

function loadRunnerPrefs(): RunnerPrefs {
  try {
    const raw = localStorage.getItem(RUNNER_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as RunnerPrefs;
      if (parsed && parsed.activeRunner) {
        return {
          activeRunner: parsed.activeRunner,
          byRunner: parsed.byRunner || {},
        };
      }
    }
    // v2 → v3: 러너별 설정은 유지하고 기본 러너만 agy + hydrogen-medium으로 전환
    const legacy = localStorage.getItem(LEGACY_RUNNER_PREFS_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy) as RunnerPrefs;
      const byRunner = parsed?.byRunner || {};
      return {
        activeRunner: DEFAULT_RUNNER,
        byRunner: {
          ...byRunner,
          agy: { ...byRunner.agy, model: DEFAULT_AGY_MODEL, effort: undefined },
        },
      };
    }
  } catch {
    // ignore
  }
  return {
    activeRunner: DEFAULT_RUNNER,
    byRunner: { agy: { model: DEFAULT_AGY_MODEL } },
  };
}

const nodeTypes = {
  concept: ConceptNode,
};

export function App() {
  const [graphs, setGraphs] = useState<GraphRecord[]>([]);
  const [activeGraphId, setActiveGraphId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<GraphSnapshot | null>(null);
  const [runners, setRunners] = useState<RunnerInfo[]>([]);
  const [runnerPrefs, setRunnerPrefs] = useState<RunnerPrefs>(loadRunnerPrefs);
  const [modelsByRunner, setModelsByRunner] = useState<
    Partial<Record<RunnerId, RunnerModelsResponse>>
  >({});
  const [loadingModelsFor, setLoadingModelsFor] = useState<RunnerId | null>(
    null
  );

  const [direction, setDirection] = useState<LayoutDirection>("LR");
  const [autoTidy, setAutoTidy] = useState<boolean>(loadAutoTidy);
  const [statusFilter, setStatusFilter] = useState<NodeStatus | "all">("all");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([]);
  const [busyNodeIds, setBusyNodeIds] = useState<Set<string>>(new Set());
  const [flowNodes, setFlowNodes] = useState<ConceptFlowNode[]>([]);

  const [askModalState, setAskModalState] = useState<{
    open: boolean;
    parentNodeId: string | null;
    prefillTitle?: string;
    prefillQuestion?: string;
  }>({ open: false, parentNodeId: null });
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);

  // Race-condition guards so stale responses from another map never overwrite active state
  const activeGraphIdRef = useRef<string | null>(null);
  activeGraphIdRef.current = activeGraphId;
  const snapshotSeqRef = useRef(0);
  const graphsSeqRef = useRef(0);
  const busySeqRef = useRef(0);
  const modelsSeqRef = useRef(0);
  const busyCountsRef = useRef<Map<string, number>>(new Map());

  const markLocalBusy = useCallback((nodeId: string, busy: boolean) => {
    const map = busyCountsRef.current;
    const cur = map.get(nodeId) ?? 0;
    const nextCount = busy ? cur + 1 : Math.max(0, cur - 1);
    if (nextCount === 0) map.delete(nodeId);
    else map.set(nodeId, nextCount);
    setBusyNodeIds((prev) => {
      const next = new Set(prev);
      if (nextCount > 0) next.add(nodeId);
      else next.delete(nodeId);
      return next;
    });
  }, []);

  const activeRunner = runnerPrefs.activeRunner;
  const runnerOptions: RunnerOptions = useMemo(() => {
    const cfg = runnerPrefs.byRunner[activeRunner] ?? {};
    return {
      runner: activeRunner,
      model: cfg.model,
      effort: cfg.effort,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
    };
  }, [activeRunner, runnerPrefs.byRunner]);

  const fetchRunnerModels = useCallback(
    async (runner: RunnerId, refresh = false) => {
      const seq = ++modelsSeqRef.current;
      const baseUrl = runnerPrefs.byRunner[runner]?.baseUrl;
      setLoadingModelsFor(runner);
      try {
        const res = await api.getRunnerModels(runner, { refresh, baseUrl });
        if (modelsSeqRef.current !== seq) return;
        setModelsByRunner((prev) => ({ ...prev, [runner]: res }));
      } catch {
        // Keep selector usable even if dynamic discovery fails
      } finally {
        if (modelsSeqRef.current === seq) {
          setLoadingModelsFor((cur) => (cur === runner ? null : cur));
        }
      }
    },
    [runnerPrefs.byRunner]
  );

  useEffect(() => {
    if (modelsByRunner[activeRunner]) return;
    fetchRunnerModels(activeRunner, false);
  }, [activeRunner, modelsByRunner, fetchRunnerModels]);

  const updateRunnerPrefs = useCallback(
    (updater: (prev: RunnerPrefs) => RunnerPrefs) => {
      setRunnerPrefs((prev) => {
        const next = updater(prev);
        try {
          localStorage.setItem(RUNNER_PREFS_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    []
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3400);
  }, []);

  const refreshGraphs = useCallback(async () => {
    const seq = ++graphsSeqRef.current;
    const { graphs: list } = await api.listGraphs();
    if (graphsSeqRef.current !== seq) return;
    setGraphs(list);
    setActiveGraphId((cur) => {
      if (cur && list.some((g) => g.id === cur)) return cur;
      return list[0]?.id ?? null;
    });
  }, []);

  const refreshSnapshot = useCallback(async (graphId: string) => {
    const seq = ++snapshotSeqRef.current;
    const busyBefore = busySeqRef.current;
    const snap = await api.getGraph(graphId);
    if (
      activeGraphIdRef.current !== graphId ||
      snapshotSeqRef.current !== seq
    ) {
      return;
    }
    setSnapshot(snap);
    if (busySeqRef.current === busyBefore) {
      setBusyNodeIds(new Set(snap.busyNodeIds ?? []));
    }
  }, []);

  useEffect(() => {
    api.getRunners().then(({ runners: list }) => {
      setRunners(list);
      updateRunnerPrefs((cur) => {
        const match = list.find((r) => r.id === cur.activeRunner);
        if (match?.available) return cur;
        const firstAvailable = list.find((r) => r.available);
        return firstAvailable
          ? { ...cur, activeRunner: firstAvailable.id }
          : cur;
      });
    });
    refreshGraphs();
  }, [refreshGraphs, updateRunnerPrefs]);

  useEffect(() => {
    busyCountsRef.current.clear();
    if (!activeGraphId) {
      setSnapshot(null);
      setFlowNodes([]);
      setBusyNodeIds(new Set());
      return;
    }
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setMultiSelectedIds([]);
    setFlowNodes([]);
    refreshSnapshot(activeGraphId);
  }, [activeGraphId, refreshSnapshot]);

  const wsConnected = useGraphSync(
    useCallback(
      (ev) => {
        if (ev.type === "graphs:changed") {
          refreshGraphs();
        } else if (ev.type === "graph:updated") {
          if (ev.graphId === activeGraphIdRef.current) {
            refreshSnapshot(ev.graphId);
          }
          if (
            ev.reason === "node_created" ||
            ev.reason === "concepts_branched" ||
            ev.reason === "node_split"
          ) {
            showToast("Graph updated live");
          }
        } else if (ev.type === "node:busy") {
          if (ev.graphId !== activeGraphIdRef.current) return;
          busySeqRef.current++;
          setBusyNodeIds((prev) => {
            const next = new Set(prev);
            if (ev.busy) next.add(ev.nodeId);
            else next.delete(ev.nodeId);
            return next;
          });
        }
      },
      [refreshGraphs, refreshSnapshot, showToast]
    ),
    useCallback(() => {
      refreshGraphs();
      if (activeGraphIdRef.current) {
        refreshSnapshot(activeGraphIdRef.current);
      }
    }, [refreshGraphs, refreshSnapshot])
  );

  const selectedNode = useMemo(
    () => snapshot?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [snapshot, selectedNodeId]
  );

  const selectedEdge = useMemo(
    () => snapshot?.edges.find((e) => e.id === selectedEdgeId) ?? null,
    [snapshot, selectedEdgeId]
  );

  const ancestorIds = useMemo(
    () =>
      snapshot
        ? collectAncestorIds(selectedNodeId, snapshot.edges, 6)
        : new Set<string>(),
    [snapshot, selectedNodeId]
  );

  const selectedAncestors = useMemo(() => {
    if (!snapshot || !selectedNodeId) return [];
    const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
    const visited = new Set<string>([selectedNodeId]);
    const collected: typeof snapshot.nodes = [];
    let frontier = [selectedNodeId];
    for (let depth = 0; depth < 6 && frontier.length > 0; depth++) {
      const next: string[] = [];
      for (const cur of frontier) {
        for (const e of snapshot.edges) {
          if (
            e.targetId === cur &&
            e.contextMode !== "exclude" &&
            !visited.has(e.sourceId)
          ) {
            visited.add(e.sourceId);
            const p = byId.get(e.sourceId);
            if (p) {
              collected.push(p);
              next.push(p.id);
            }
          }
        }
      }
      frontier = next;
    }
    return collected.reverse();
  }, [snapshot, selectedNodeId]);

  const handleExpandNode = useCallback(
    async (node: { id: string; graphId?: string }) => {
      const targetGraphId = node.graphId || activeGraphIdRef.current;
      markLocalBusy(node.id, true);
      try {
        await api.expandNode(node.id, runnerOptions);
        if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
          await refreshSnapshot(targetGraphId);
        }
      } catch (err) {
        if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
          await refreshSnapshot(targetGraphId);
        }
        showToast(`Error: ${(err as Error).message}`);
      } finally {
        markLocalBusy(node.id, false);
      }
    },
    [markLocalBusy, refreshSnapshot, runnerOptions, showToast]
  );

  const handleSplitNode = useCallback(
    async (node: { id: string; graphId?: string }) => {
      const targetGraphId = node.graphId || activeGraphIdRef.current;
      markLocalBusy(node.id, true);
      try {
        await api.splitNodeWithAi(node.id, runnerOptions);
        if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
          await refreshSnapshot(targetGraphId);
          showToast("Split into child concept cards");
        }
      } catch (err) {
        if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
          await refreshSnapshot(targetGraphId);
        }
        showToast(`Split error: ${(err as Error).message}`);
      } finally {
        markLocalBusy(node.id, false);
      }
    },
    [markLocalBusy, refreshSnapshot, runnerOptions, showToast]
  );

  const handleToggleMastered = useCallback(
    async (node: { id: string; status: NodeStatus; graphId?: string }) => {
      const targetGraphId = node.graphId || activeGraphIdRef.current;
      const nextStatus: NodeStatus =
        node.status === "mastered" ? "learning" : "mastered";
      await api.updateNode(node.id, { status: nextStatus });
      if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
        await refreshSnapshot(targetGraphId);
      }
    },
    [refreshSnapshot]
  );

  const handleOpenBranch = useCallback(
    (target: { id: string }) => {
      setAskModalState({ open: true, parentNodeId: target.id });
    },
    []
  );

  // Build React Flow nodes whenever snapshot/filter/selection/busy changes
  useEffect(() => {
    if (!snapshot || snapshot.graph.id !== activeGraphId) {
      setFlowNodes((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const visibleNodes =
      statusFilter === "all"
        ? snapshot.nodes
        : snapshot.nodes.filter((n) => n.status === statusFilter);
    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = snapshot.edges.filter(
      (e) => visibleIds.has(e.sourceId) && visibleIds.has(e.targetId)
    );
    const positions = computePositions(visibleNodes, visibleEdges, direction, {
      autoTidy,
    });

    setFlowNodes((prev) => {
      const prevSelectedById = new Map(
        prev.map((pn) => [pn.id, Boolean(pn.selected)])
      );
      return visibleNodes.map((n) => ({
        id: n.id,
        type: "concept",
        position: positions[n.id] ?? { x: 0, y: 0 },
        selected: prevSelectedById.get(n.id) ?? n.id === selectedNodeId,
        data: {
          record: n,
          isBusy: busyNodeIds.has(n.id),
          isContextAncestor: ancestorIds.has(n.id),
          isSelectedNode: n.id === selectedNodeId,
          messageCount: snapshot.messagesByNode[n.id]?.length ?? 0,
          direction,
          onExpand: handleExpandNode,
          onBranch: handleOpenBranch,
          onSplit: handleSplitNode,
          onToggleMastered: handleToggleMastered,
        },
      }));
    });
  }, [
    snapshot,
    activeGraphId,
    statusFilter,
    direction,
    autoTidy,
    selectedNodeId,
    busyNodeIds,
    ancestorIds,
    handleExpandNode,
    handleOpenBranch,
    handleSplitNode,
    handleToggleMastered,
  ]);

  const flowEdges: Edge[] = useMemo(() => {
    if (!snapshot || snapshot.graph.id !== activeGraphId) return [];
    const visibleIds = new Set(
      (statusFilter === "all"
        ? snapshot.nodes
        : snapshot.nodes.filter((n) => n.status === statusFilter)
      ).map((n) => n.id)
    );
    return snapshot.edges
      .filter((e) => visibleIds.has(e.sourceId) && visibleIds.has(e.targetId))
      .map((e) => {
        const isExcluded = e.contextMode === "exclude";
        const isFull = e.contextMode === "full";
        const isEdgeSelected = e.id === selectedEdgeId;
        const onContextPath =
          !isExcluded &&
          ancestorIds.has(e.sourceId) &&
          ancestorIds.has(e.targetId);

        const baseLabel =
          e.label || (e.relation === "branches" ? "" : e.relation);
        const modeSuffix = isExcluded
          ? "excluded"
          : isFull
            ? "full"
            : "";
        const edgeText = [baseLabel, modeSuffix].filter(Boolean).join(" · ");

        return {
          id: e.id,
          source: e.sourceId,
          target: e.targetId,
          selected: isEdgeSelected,
          label: edgeText || undefined,
          animated: e.relation === "merges" || onContextPath,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: isEdgeSelected
              ? "#a5b4fc"
              : isExcluded
                ? "#475569"
                : onContextPath
                  ? "#38bdf8"
                  : isFull
                    ? "#818cf8"
                    : "#64748b",
          },
          style: {
            stroke: isEdgeSelected
              ? "#a5b4fc"
              : isExcluded
                ? "#334155"
                : onContextPath
                  ? "#38bdf8"
                  : isFull
                    ? "#818cf8"
                    : "#475569",
            strokeWidth: isEdgeSelected || isFull || onContextPath ? 2.4 : 1.5,
            strokeDasharray: isExcluded
              ? "3 4"
              : e.relation === "compares" || e.relation === "prerequisite"
                ? "5 4"
                : undefined,
            opacity: isExcluded ? 0.55 : 1,
          },
        };
      });
  }, [snapshot, activeGraphId, statusFilter, ancestorIds, selectedEdgeId]);

  const onNodesChange = useCallback((changes: NodeChange<ConceptFlowNode>[]) => {
    setFlowNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  const updateAutoTidy = useCallback((next: boolean) => {
    setAutoTidy(next);
    try {
      localStorage.setItem(AUTO_TIDY_KEY, String(next));
    } catch {
      // ignore
    }
  }, []);

  const onNodeDragStop = useCallback(
    async (_: unknown, node: ConceptFlowNode) => {
      if (autoTidy) {
        updateAutoTidy(false);
        showToast("Manual layout enabled — click Layout anytime to re-tidy");
      }
      await api.updateNode(node.id, {
        posX: Math.round(node.position.x),
        posY: Math.round(node.position.y),
      });
    },
    [autoTidy, showToast, updateAutoTidy]
  );

  const onConnect = useCallback(
    async (conn: Connection) => {
      const targetGraphId = activeGraphIdRef.current;
      if (!targetGraphId || !conn.source || !conn.target) return;
      await api.createEdge(targetGraphId, conn.source, conn.target, "branches");
      if (activeGraphIdRef.current === targetGraphId) {
        await refreshSnapshot(targetGraphId);
      }
    },
    [refreshSnapshot]
  );

  const onSelectionChange = useCallback(
    (params: OnSelectionChangeParams) => {
      const nextIds = params.nodes.map((n) => n.id);
      setMultiSelectedIds((prev) => {
        if (
          prev.length === nextIds.length &&
          prev.every((id, i) => id === nextIds[i])
        ) {
          return prev;
        }
        return nextIds;
      });
    },
    []
  );

  const handleAutoLayout = async (nextDir?: LayoutDirection) => {
    const targetGraphId = activeGraphIdRef.current;
    if (!snapshot || !targetGraphId) return;
    const dir = nextDir ?? direction;
    updateAutoTidy(true);
    const positions = computePositions(
      snapshot.nodes,
      snapshot.edges,
      dir,
      { autoTidy: true, forceAll: true }
    );
    await api.batchUpdatePositions(
      targetGraphId,
      snapshot.nodes.map((n) => ({
        id: n.id,
        posX: positions[n.id].x,
        posY: positions[n.id].y,
      }))
    );
    if (activeGraphIdRef.current === targetGraphId) {
      await refreshSnapshot(targetGraphId);
    }
  };

  const handleCreateGraph = async () => {
    const title = window.prompt("New study map title:", "New Concept Map");
    if (!title?.trim()) return;
    const { graph } = await api.createGraph(title.trim());
    await refreshGraphs();
    setActiveGraphId(graph.id);
    setSelectedNodeId(null);
  };

  const handleDeleteGraph = async () => {
    if (!activeGraphId || graphs.length <= 1) return;
    if (!window.confirm("Delete the current study map and all its nodes?")) return;
    await api.deleteGraph(activeGraphId);
    setSelectedNodeId(null);
    await refreshGraphs();
  };

  const handleExportMarkdown = async () => {
    if (!activeGraphId) return;
    const { markdown } = await api.exportMarkdown(activeGraphId);
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${snapshot?.graph.title || "concept-graph"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Downloaded Markdown notes");
  };

  const handleAskModalSubmit = async (payload: {
    title: string;
    question: string;
    relation: EdgeRelation;
    mode: "ask" | "ghost";
  }) => {
    const targetGraphId = activeGraphIdRef.current;
    if (!targetGraphId) return;
    const parentIds = askModalState.parentNodeId
      ? [askModalState.parentNodeId]
      : [];

    if (payload.mode === "ghost") {
      const { node } = await api.createNode(targetGraphId, {
        title: payload.title || payload.question.slice(0, 36),
        question: payload.question,
        status: "ghost",
        parentIds,
        relation: payload.relation,
      });
      if (activeGraphIdRef.current === targetGraphId) {
        await refreshSnapshot(targetGraphId);
        if (activeGraphIdRef.current === targetGraphId) {
          setSelectedNodeId(node.id);
        }
      }
      return;
    }

    try {
      const { node } = await api.askNewNode(targetGraphId, {
        ...runnerOptions,
        title: payload.title || undefined,
        question: payload.question,
        parentIds,
        relation: payload.relation,
      });
      if (activeGraphIdRef.current === targetGraphId) {
        await refreshSnapshot(targetGraphId);
        if (activeGraphIdRef.current === targetGraphId) {
          setSelectedNodeId(node.id);
        }
      }
    } catch (err) {
      if (activeGraphIdRef.current === targetGraphId) {
        await refreshSnapshot(targetGraphId);
      }
      showToast(`Runner error: ${(err as Error).message}`);
    }
  };

  const handleMergeSelected = async () => {
    const targetGraphId = activeGraphIdRef.current;
    if (!targetGraphId || multiSelectedIds.length < 2) return;
    setMerging(true);
    try {
      const { node } = await api.mergeNodes(targetGraphId, {
        ...runnerOptions,
        nodeIds: multiSelectedIds,
      });
      if (activeGraphIdRef.current === targetGraphId) {
        await refreshSnapshot(targetGraphId);
        if (activeGraphIdRef.current === targetGraphId) {
          setSelectedNodeId(node.id);
          showToast("Merged selected concepts into summary card");
        }
      }
    } catch (err) {
      showToast(`Merge error: ${(err as Error).message}`);
    } finally {
      setMerging(false);
    }
  };

  const handleLinkSelected = async () => {
    const targetGraphId = activeGraphIdRef.current;
    if (!targetGraphId || multiSelectedIds.length !== 2) return;
    await api.createEdge(
      targetGraphId,
      multiSelectedIds[0],
      multiSelectedIds[1],
      "branches"
    );
    if (activeGraphIdRef.current === targetGraphId) {
      await refreshSnapshot(targetGraphId);
      showToast("Linked two concepts");
    }
  };

  const handleSetEdgeContextMode = async (
    edgeId: string,
    contextMode: EdgeContextMode
  ) => {
    const targetGraphId = activeGraphIdRef.current;
    await api.updateEdge(edgeId, { contextMode });
    if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
      await refreshSnapshot(targetGraphId);
    }
  };

  const handleDeleteSelectedEdge = async (edgeId: string) => {
    const targetGraphId = activeGraphIdRef.current;
    await api.deleteEdge(edgeId);
    setSelectedEdgeId(null);
    if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
      await refreshSnapshot(targetGraphId);
      showToast("Disconnected wire (nodes preserved)");
    }
  };

  const modalParentNode =
    snapshot?.nodes.find((n) => n.id === askModalState.parentNodeId) ?? null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#0b0f17]">
      <TopBar
        graphs={graphs}
        activeGraphId={activeGraphId}
        onSelectGraph={(id) => {
          setActiveGraphId(id);
        }}
        onCreateGraph={handleCreateGraph}
        onDeleteGraph={handleDeleteGraph}
        runners={runners}
        activeRunner={activeRunner}
        runnerOptions={runnerOptions}
        activeModelCatalog={modelsByRunner[activeRunner]}
        loadingModels={loadingModelsFor === activeRunner}
        onRefreshModels={() => fetchRunnerModels(activeRunner, true)}
        onSelectRunner={(runner) =>
          updateRunnerPrefs((cur) => ({ ...cur, activeRunner: runner }))
        }
        onUpdateActiveRunnerSettings={(patch) =>
          updateRunnerPrefs((cur) => ({
            ...cur,
            byRunner: {
              ...cur.byRunner,
              [cur.activeRunner]: {
                ...cur.byRunner[cur.activeRunner],
                ...patch,
              },
            },
          }))
        }
        direction={direction}
        onToggleDirection={() => {
          const next = direction === "LR" ? "TB" : "LR";
          setDirection(next);
          handleAutoLayout(next);
        }}
        autoTidy={autoTidy}
        onToggleAutoTidy={() => {
          const next = !autoTidy;
          if (next) {
            handleAutoLayout();
          } else {
            updateAutoTidy(false);
          }
        }}
        onAutoLayout={() => handleAutoLayout()}
        statusFilter={statusFilter}
        onChangeStatusFilter={setStatusFilter}
        onOpenAskRoot={() =>
          setAskModalState({ open: true, parentNodeId: null })
        }
        onExportMarkdown={handleExportMarkdown}
        onOpenMcpModal={() => setMcpModalOpen(true)}
        wsConnected={wsConnected}
      />

      <div className="relative flex min-h-0 min-w-0 w-full flex-1 overflow-hidden">
        <div className="relative h-full min-h-0 min-w-0 flex-1 overflow-hidden">
          <ReactFlow
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={nodeTypes}
            deleteKeyCode={null}
            onNodesChange={onNodesChange}
            onNodeDragStop={onNodeDragStop}
            onConnect={onConnect}
            onSelectionChange={onSelectionChange}
            onNodeClick={(_e, node) => {
              setSelectedEdgeId(null);
              setSelectedNodeId(node.id);
            }}
            onEdgeClick={(_e, edge) => {
              setSelectedNodeId(null);
              setSelectedEdgeId(edge.id);
            }}
            onPaneClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
            }}
            fitView
            fitViewOptions={{ padding: 0.2 }}
            minZoom={0.25}
            maxZoom={1.7}
            proOptions={{ hideAttribution: true }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={22}
              size={1.2}
              color="#1e293b"
            />
            <Controls />
            <MiniMap
              nodeColor={(n) => {
                const status = (n.data as ConceptFlowNode["data"])?.record
                  ?.status;
                if (status === "ghost") return "#f59e0b";
                if (status === "mastered") return "#10b981";
                return "#6366f1";
              }}
              maskColor="rgba(11, 15, 23, 0.72)"
            />
          </ReactFlow>

          {/* Selected Edge Context Control Bar */}
          {selectedEdge && (
            <div className="absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-slate-700 bg-[#111827]/95 px-3.5 py-2 shadow-2xl backdrop-blur">
              <span className="text-xs font-medium text-slate-300">
                Wire context:
              </span>
              {(["summary", "full", "exclude"] as EdgeContextMode[]).map(
                (mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() =>
                      handleSetEdgeContextMode(selectedEdge.id, mode)
                    }
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      selectedEdge.contextMode === mode
                        ? mode === "exclude"
                          ? "bg-slate-600 text-white"
                          : mode === "full"
                            ? "bg-indigo-600 text-white"
                            : "bg-sky-600 text-white"
                        : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                    }`}
                  >
                    {mode === "summary"
                      ? "Summary"
                      : mode === "full"
                        ? "Full Content"
                        : "Exclude"}
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => handleDeleteSelectedEdge(selectedEdge.id)}
                className="ml-1 inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-200 hover:bg-rose-500/30"
              >
                <Unlink className="h-3.5 w-3.5" />
                Disconnect
              </button>
            </div>
          )}

          {/* Multi-select action bar */}
          {multiSelectedIds.length >= 2 && !selectedEdge && (
            <div className="absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-slate-700 bg-[#111827]/95 px-4 py-2 shadow-2xl backdrop-blur">
              <span className="text-xs font-medium text-slate-300">
                {multiSelectedIds.length} selected
              </span>
              {multiSelectedIds.length === 2 && (
                <button
                  type="button"
                  onClick={handleLinkSelected}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Link
                </button>
              )}
              <button
                type="button"
                disabled={merging}
                onClick={handleMergeSelected}
                className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-purple-500 disabled:opacity-50"
              >
                {merging ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <GitMerge className="h-3.5 w-3.5" />
                )}
                Merge Summary
              </button>
            </div>
          )}

          {/* Toast */}
          {toast && (
            <div className="absolute top-4 left-1/2 z-30 -translate-x-1/2 rounded-full border border-indigo-500/40 bg-[#131b2e]/95 px-4 py-1.5 text-xs font-medium text-indigo-100 shadow-lg backdrop-blur">
              {toast}
            </div>
          )}
        </div>

        <NodeDrawer
          node={selectedNode}
          ancestors={selectedAncestors}
          contextSyncKey={`${snapshot?.graph.updatedAt ?? ""}:${selectedAncestors
            .map((a) => `${a.id}@${a.contentVersion}`)
            .join(",")}:${(snapshot?.edges ?? [])
            .map((e) => `${e.id}:${e.contextMode}`)
            .join(",")}`}
          messages={
            selectedNode
              ? snapshot?.messagesByNode[selectedNode.id] ?? []
              : []
          }
          isBusy={selectedNode ? busyNodeIds.has(selectedNode.id) : false}
          runner={runnerOptions.runner}
          onClose={() => setSelectedNodeId(null)}
          onSelectNode={(id) => setSelectedNodeId(id)}
          onUpdateNode={async (id, patch) => {
            const targetGraphId = activeGraphIdRef.current;
            await api.updateNode(id, patch);
            if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
              await refreshSnapshot(targetGraphId);
            }
          }}
          onExpand={handleExpandNode}
          onSplit={handleSplitNode}
          onOpenBranchModal={(target, prefill) =>
            setAskModalState({
              open: true,
              parentNodeId: target.id,
              prefillTitle: prefill,
              prefillQuestion: prefill
                ? `What is '${prefill}' and how does it relate to ${target.title}?`
                : "",
            })
          }
          onAddEmptyGhost={async (parent) => {
            const title = window.prompt("New Ghost concept title to explore later:");
            const targetGraphId = activeGraphIdRef.current;
            if (!title?.trim() || !targetGraphId) return;
            await api.createNode(targetGraphId, {
              title: title.trim(),
              question: `Explain ${title.trim()}.`,
              status: "ghost",
              parentIds: [parent.id],
              relation: "branches",
            });
            if (activeGraphIdRef.current === targetGraphId) {
              await refreshSnapshot(targetGraphId);
            }
          }}
          onDelete={async (target) => {
            const targetGraphId = activeGraphIdRef.current;
            if (!window.confirm(`Delete node "${target.title}"?`)) return;
            await api.deleteNode(target.id, false);
            setSelectedNodeId(null);
            if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
              await refreshSnapshot(targetGraphId);
            }
          }}
          onSendChat={async (nodeId, message) => {
            const targetGraphId = activeGraphIdRef.current;
            markLocalBusy(nodeId, true);
            try {
              await api.chatInNode(nodeId, { ...runnerOptions, message });
              if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
                await refreshSnapshot(targetGraphId);
              }
            } catch (err) {
              if (targetGraphId && activeGraphIdRef.current === targetGraphId) {
                await refreshSnapshot(targetGraphId);
              }
              showToast(`Chat error: ${(err as Error).message}`);
            } finally {
              markLocalBusy(nodeId, false);
            }
          }}
        />
      </div>

      <AskModal
        key={`${askModalState.parentNodeId ?? "root"}-${askModalState.prefillTitle ?? ""}-${askModalState.open}`}
        open={askModalState.open}
        parentNode={modalParentNode}
        runner={runnerOptions.runner}
        model={runnerOptions.model}
        effort={runnerOptions.effort}
        initialTitle={askModalState.prefillTitle}
        initialQuestion={askModalState.prefillQuestion}
        onClose={() =>
          setAskModalState({ open: false, parentNodeId: null })
        }
        onSubmit={handleAskModalSubmit}
      />

      <McpModal
        open={mcpModalOpen}
        onClose={() => setMcpModalOpen(false)}
        runners={runners}
        activeGraphId={activeGraphId}
      />
    </div>
  );
}
export default App;
