import dagre from "@dagrejs/dagre";
import type { ConceptEdgeRecord, ConceptNodeRecord } from "@shared/types";

export type LayoutDirection = "LR" | "TB";

export const NODE_WIDTH = 276;
export const NODE_HEIGHT = 132;

export function computeDagrePositions(
  nodes: ConceptNodeRecord[],
  edges: ConceptEdgeRecord[],
  direction: LayoutDirection,
  forceAll = false
): Record<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: direction,
    nodesep: direction === "LR" ? 42 : 54,
    ranksep: direction === "LR" ? 115 : 88,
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

  const positions: Record<string, { x: number; y: number }> = {};
  for (const n of nodes) {
    if (!forceAll && n.posX !== null && n.posY !== null) {
      positions[n.id] = { x: n.posX, y: n.posY };
      continue;
    }
    const layouted = g.node(n.id);
    positions[n.id] = {
      x: Math.round((layouted?.x ?? 0) - NODE_WIDTH / 2),
      y: Math.round((layouted?.y ?? 0) - NODE_HEIGHT / 2),
    };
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
