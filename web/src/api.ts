import { useEffect, useRef, useState } from "react";
import type {
  ConceptEdgeRecord,
  ConceptNodeRecord,
  ContextPreviewResult,
  EdgeContextMode,
  EdgeRelation,
  GraphRecord,
  GraphSnapshot,
  NodeMessageRecord,
  NodeStatus,
  RunnerId,
  RunnerInfo,
  RunnerModelsResponse,
  RunnerOptions,
  ServerInfo,
  WsServerEvent,
} from "@shared/types";

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getInfo: () => reqJson<ServerInfo>("/api/info"),
  getRunners: () => reqJson<{ runners: RunnerInfo[] }>("/api/runners"),
  getRunnerModels: (
    runner: RunnerId,
    opts?: { refresh?: boolean; baseUrl?: string }
  ) => {
    const params = new URLSearchParams();
    if (opts?.refresh) params.set("refresh", "1");
    if (opts?.baseUrl) params.set("baseUrl", opts.baseUrl);
    const qs = params.toString();
    return reqJson<RunnerModelsResponse>(
      `/api/runners/${encodeURIComponent(runner)}/models${qs ? `?${qs}` : ""}`
    );
  },
  listGraphs: () => reqJson<{ graphs: GraphRecord[] }>("/api/graphs"),
  createGraph: (title: string, description = "") =>
    reqJson<{ graph: GraphRecord }>("/api/graphs", {
      method: "POST",
      body: JSON.stringify({ title, description }),
    }),
  deleteGraph: (id: string) =>
    reqJson<{ ok: boolean }>(`/api/graphs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  getGraph: (id: string) =>
    reqJson<GraphSnapshot>(`/api/graphs/${encodeURIComponent(id)}`),
  batchUpdatePositions: (
    graphId: string,
    positions: Array<{ id: string; posX: number; posY: number }>
  ) =>
    reqJson<{ updatedCount: number }>(
      `/api/graphs/${encodeURIComponent(graphId)}/positions`,
      { method: "PATCH", body: JSON.stringify({ positions }) }
    ),
  exportMarkdown: (id: string) =>
    reqJson<{ markdown: string }>(
      `/api/graphs/${encodeURIComponent(id)}/export?format=json`
    ),
  createNode: (
    graphId: string,
    payload: {
      title: string;
      question?: string;
      summary?: string;
      content?: string;
      status?: NodeStatus;
      parentIds?: string[];
      relation?: EdgeRelation;
    }
  ) =>
    reqJson<{ node: ConceptNodeRecord }>(
      `/api/graphs/${encodeURIComponent(graphId)}/nodes`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  getContextPreview: (nodeId: string, followUp?: string) => {
    const qs = followUp
      ? `?followUp=${encodeURIComponent(followUp)}`
      : "";
    return reqJson<ContextPreviewResult>(
      `/api/nodes/${encodeURIComponent(nodeId)}/context-preview${qs}`
    );
  },
  updateNode: (
    nodeId: string,
    patch: Partial<{
      title: string;
      question: string;
      summary: string;
      content: string;
      status: NodeStatus;
      posX: number | null;
      posY: number | null;
    }>
  ) =>
    reqJson<{ node: ConceptNodeRecord }>(
      `/api/nodes/${encodeURIComponent(nodeId)}`,
      { method: "PATCH", body: JSON.stringify(patch) }
    ),
  deleteNode: (nodeId: string, cascadeGhosts = false) =>
    reqJson<{ deletedIds: string[] }>(
      `/api/nodes/${encodeURIComponent(nodeId)}?cascadeGhosts=${cascadeGhosts}`,
      { method: "DELETE" }
    ),
  createEdge: (
    graphId: string,
    sourceId: string,
    targetId: string,
    relation: EdgeRelation = "branches",
    label = "",
    contextMode: EdgeContextMode = "summary"
  ) =>
    reqJson<{ edge: ConceptEdgeRecord }>(
      `/api/graphs/${encodeURIComponent(graphId)}/edges`,
      {
        method: "POST",
        body: JSON.stringify({
          sourceId,
          targetId,
          relation,
          label,
          contextMode,
        }),
      }
    ),
  updateEdge: (
    edgeId: string,
    patch: Partial<{
      relation: EdgeRelation;
      label: string;
      contextMode: EdgeContextMode;
    }>
  ) =>
    reqJson<{ edge: ConceptEdgeRecord }>(
      `/api/edges/${encodeURIComponent(edgeId)}`,
      { method: "PATCH", body: JSON.stringify(patch) }
    ),
  deleteEdge: (edgeId: string) =>
    reqJson<{ ok: boolean }>(`/api/edges/${encodeURIComponent(edgeId)}`, {
      method: "DELETE",
    }),
  askNewNode: (
    graphId: string,
    payload: RunnerOptions & {
      title?: string;
      question: string;
      parentIds?: string[];
      relation?: EdgeRelation;
    }
  ) =>
    reqJson<{ node: ConceptNodeRecord; spawnedGhosts: ConceptNodeRecord[] }>(
      `/api/graphs/${encodeURIComponent(graphId)}/ask`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  expandNode: (
    nodeId: string,
    payload: RunnerOptions & { question?: string }
  ) =>
    reqJson<{ node: ConceptNodeRecord; spawnedGhosts: ConceptNodeRecord[] }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/expand`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  chatInNode: (
    nodeId: string,
    payload: RunnerOptions & { message: string }
  ) =>
    reqJson<{
      userMsg: NodeMessageRecord;
      assistantMsg: NodeMessageRecord;
      spawnedGhosts: ConceptNodeRecord[];
    }>(`/api/nodes/${encodeURIComponent(nodeId)}/chat`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  splitNodeWithAi: (nodeId: string, payload: RunnerOptions) =>
    reqJson<{
      parent: ConceptNodeRecord;
      children: ConceptNodeRecord[];
    }>(`/api/nodes/${encodeURIComponent(nodeId)}/split`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  mergeNodes: (
    graphId: string,
    payload: RunnerOptions & { nodeIds: string[] }
  ) =>
    reqJson<{ node: ConceptNodeRecord }>(
      `/api/graphs/${encodeURIComponent(graphId)}/merge`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
};

export function useGraphSync(
  onEvent: (ev: WsServerEvent) => void,
  onReconnect?: () => void
): boolean {
  const [connected, setConnected] = useState(false);
  const handlerRef = useRef(onEvent);
  const reconnectRef = useRef(onReconnect);
  const hasConnectedOnceRef = useRef(false);
  handlerRef.current = onEvent;
  reconnectRef.current = onReconnect;

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (!active) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => {
        if (!active) return;
        setConnected(true);
        if (hasConnectedOnceRef.current) {
          reconnectRef.current?.();
        }
        hasConnectedOnceRef.current = true;
      };
      ws.onclose = () => {
        if (!active) return;
        setConnected(false);
        reconnectTimer = window.setTimeout(connect, 1800);
      };
      ws.onerror = () => {
        ws?.close();
      };
      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as WsServerEvent;
          handlerRef.current(parsed);
        } catch {
          // ignore malformed messages
        }
      };
    };

    connect();
    return () => {
      active = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);

  return connected;
}
