import dagre from "@dagrejs/dagre";
import type { ConceptEdgeRecord, ConceptNodeRecord } from "@shared/types";

export type LayoutDirection = "LR" | "TB";

export const NODE_WIDTH = 284;
export const NODE_HEIGHT = 188;

function rectsOverlap(
  a: { x: number; y: number },
  b: { x: number; y: number },
  padX = 24,
  padY = 24
): boolean {
  return (
    Math.abs(a.x - b.x) < NODE_WIDTH + padX &&
    Math.abs(a.y - b.y) < NODE_HEIGHT + padY
  );
}

export function computeDagrePositions(
  nodes: ConceptNodeRecord[],
  edges: ConceptEdgeRecord[],
  direction: LayoutDirection,
  forceAll = false
): Record<string, { x: number; y: number }> {
  return computePositions(nodes, edges, direction, {
    autoTidy: forceAll,
    forceAll,
  });
}

export function computePositions(
  nodes: ConceptNodeRecord[],
  edges: ConceptEdgeRecord[],
  direction: LayoutDirection,
  options: { autoTidy: boolean; forceAll?: boolean }
): Record<string, { x: number; y: number }> {
  const { autoTidy, forceAll = false } = options;

  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: direction,
    align: "UL",
    acyclicer: "greedy",
    nodesep: direction === "LR" ? 36 : 48,
    ranksep: direction === "LR" ? 150 : 96,
    marginx: 40,
    marginy: 40,
  });

  for (const n of nodes) {
    g.setNode(n.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  for (const e of edges) {
    if (g.hasNode(e.sourceId) && g.hasNode(e.targetId)) {
      g.setEdge(e.sourceId, e.targetId);
    }
  }

  dagre.layout(g);

  // In Auto-Tidy mode (or forceAll), give every node its fresh coherent Dagre slot
  if (forceAll || autoTidy) {
    const positions: Record<string, { x: number; y: number }> = {};
    for (const n of nodes) {
      const layouted = g.node(n.id);
      positions[n.id] = {
        x: Math.round((layouted?.x ?? 0) - NODE_WIDTH / 2),
        y: Math.round((layouted?.y ?? 0) - NODE_HEIGHT / 2),
      };
    }
    return positions;
  }

  // Manual layout mode: keep saved positions and place new unpositioned nodes
  // near their parent without colliding with any already-placed card.
  const positions: Record<string, { x: number; y: number }> = {};
  const placed: Array<{ x: number; y: number }> = [];

  for (const n of nodes) {
    if (n.posX !== null && n.posY !== null) {
      const pos = { x: n.posX, y: n.posY };
      positions[n.id] = pos;
      placed.push(pos);
    }
  }

  const parentByTarget = new Map<string, string>();
  for (const e of edges) {
    if (!parentByTarget.has(e.targetId)) {
      parentByTarget.set(e.targetId, e.sourceId);
    }
  }

  for (const n of nodes) {
    if (positions[n.id]) continue;
    const parentId = parentByTarget.get(n.id);
    const parentPos = parentId ? positions[parentId] : undefined;
    const layouted = g.node(n.id);

    const candidate = parentPos
      ? direction === "LR"
        ? { x: parentPos.x + NODE_WIDTH + 140, y: parentPos.y }
        : { x: parentPos.x, y: parentPos.y + NODE_HEIGHT + 88 }
      : {
          x: Math.round((layouted?.x ?? 0) - NODE_WIDTH / 2),
          y: Math.round((layouted?.y ?? 0) - NODE_HEIGHT / 2),
        };

    let guard = 0;
    while (placed.some((p) => rectsOverlap(candidate, p)) && guard < 100) {
      if (direction === "LR") {
        candidate.y += NODE_HEIGHT + 28;
      } else {
        candidate.x += NODE_WIDTH + 32;
      }
      guard++;
    }

    positions[n.id] = candidate;
    placed.push(candidate);
  }

  return positions;
}

/**
 * Matches server compileNodeContext rules exactly: max 6 hops upstream,
 * skipping edges marked `exclude` and excluding sibling branches.
 */
export function collectAncestorIds(
  targetNodeId: string | null,
  edges: ConceptEdgeRecord[],
  maxHops = 6
): Set<string> {
  const result = new Set<string>();
  if (!targetNodeId) return result;
  result.add(targetNodeId);

  let frontier: string[] = [targetNodeId];
  for (let depth = 0; depth < maxHops && frontier.length > 0; depth++) {
    const nextFrontier: string[] = [];
    for (const cur of frontier) {
      for (const e of edges) {
        if (e.targetId === cur && e.contextMode !== "exclude") {
          if (!result.has(e.sourceId)) {
            result.add(e.sourceId);
            nextFrontier.push(e.sourceId);
          }
        }
      }
    }
    frontier = nextFrontier;
  }
  return result;
}
