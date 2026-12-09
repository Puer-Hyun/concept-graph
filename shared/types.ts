export type NodeStatus = "ghost" | "learning" | "mastered";

export type NodeKind = "concept" | "question" | "summary" | "note";

export type EdgeRelation =
  | "branches"
  | "explains"
  | "prerequisite"
  | "compares"
  | "merges"
  | "splits";

export type EdgeContextMode = "summary" | "full" | "exclude";

export type RunnerId = "pi" | "claude" | "codex" | "agy" | "openai-compat";

export type RunnerBillingKind = "cli-account" | "local-http" | "custom-http";

export interface GraphRecord {
  id: string;
  title: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConceptNodeRecord {
  id: string;
  graphId: string;
  title: string;
  question: string;
  summary: string;
  content: string;
  status: NodeStatus;
  nodeKind: NodeKind;
  runner: string;
  tags: string[];
  posX: number | null;
  posY: number | null;
  contentVersion: number;
  contextFingerprint: string;
  previousContent: string;
  lastError: string;
  isStale?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ConceptEdgeRecord {
  id: string;
  graphId: string;
  sourceId: string;
  targetId: string;
  relation: EdgeRelation;
  label: string;
  contextMode: EdgeContextMode;
  createdAt: string;
}

export interface NodeMessageRecord {
  id: string;
  nodeId: string;
  role: "user" | "assistant";
  content: string;
  runner: string;
  createdAt: string;
}

export interface GraphSnapshot {
  graph: GraphRecord;
  nodes: ConceptNodeRecord[];
  edges: ConceptEdgeRecord[];
  messagesByNode: Record<string, NodeMessageRecord[]>;
  busyNodeIds?: string[];
}

export interface RunnerInfo {
  id: RunnerId;
  label: string;
  available: boolean;
  command: string;
  description: string;
  billingKind: RunnerBillingKind;
}

export interface RunnerOptions {
  runner: RunnerId;
  model?: string;
  effort?: string;
  baseUrl?: string;
  apiKey?: string;
}

export interface RunnerModelOption {
  id: string;
  label: string;
  efforts?: string[];
}

export interface RunnerModelsResponse {
  runner: RunnerId;
  models: RunnerModelOption[];
  defaultModel?: string;
  effortLevels: string[];
  effortLabel?: string;
}

export interface SubconceptSuggestion {
  title: string;
  question: string;
  relation: EdgeRelation;
  summary?: string;
}

export interface ContextPreviewItem {
  nodeId: string;
  title: string;
  mode: "summary" | "full";
  excerpt: string;
  truncated: boolean;
}

export interface ContextPreviewResult {
  nodeId: string;
  ancestorCount: number;
  messageCount: number;
  estimatedTokens: number;
  items: ContextPreviewItem[];
  truncatedCurrentContent: boolean;
  promptPreview: string;
}

export interface ServerInfo {
  cliPath: string;
  dbPath: string;
  serverUrl: string;
}

export type WsServerEvent =
  | { type: "graph:updated"; graphId: string; reason: string }
  | { type: "graphs:changed" }
  | { type: "node:busy"; graphId: string; nodeId: string; busy: boolean };

export interface NodeContextResult {
  node: ConceptNodeRecord;
  ancestors: ConceptNodeRecord[];
  children: ConceptNodeRecord[];
  messages: NodeMessageRecord[];
  edges: ConceptEdgeRecord[];
}
