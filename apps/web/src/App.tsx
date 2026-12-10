import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { layoutGraph } from "./layout";
import { FAULTS, MOCK_CASCADE, MOCK_GRAPH, MOCK_SNIPPETS } from "./mock";
import type { GraphNode, Severity } from "./types";

interface CircuitNodeData extends Record<string, unknown> {
  node: GraphNode;
  severity?: Severity;
  hop?: number;
}

type CircuitNode = Node<CircuitNodeData, "circuit">;

const SEVERITIES: Severity[] = ["HARD_CRASH", "SILENT_CORRUPTION", "GRACEFUL_DEGRADE"];

function CircuitNodeView({ data }: NodeProps<CircuitNode>) {
  const { node, severity, hop } = data;
  return (
    <div className={`node ${severity ? `node--${severity}` : ""}`}>
      <Handle type="target" position={Position.Left} className="handle" />
      <div className="node__top">
        <span className="node__dot" />
        <span className="node__type">{node.type.replace(/_/g, " ")}</span>
        {hop ? <span className="node__hop">H{hop}</span> : null}
      </div>
      <div className="node__name">{node.name}</div>
      <div className="node__ref">
        {node.ref.file.split("/").slice(-2).join("/")}:{node.ref.startLine}
      </div>
      <Handle type="source" position={Position.Right} className="handle" />
    </div>
  );
}

const nodeTypes = { circuit: CircuitNodeView };

export default function App() {
  const [activeHop, setActiveHop] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fault, setFault] = useState<string>(FAULTS[0]);

  const maxHop = Math.max(...MOCK_CASCADE.map((hop) => hop.hop));

  useEffect(() => {
    if (!playing) return;
    if (activeHop >= maxHop) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setActiveHop((hop) => hop + 1), 900);
    return () => clearTimeout(timer);
  }, [playing, activeHop, maxHop]);

  const severityByNode = useMemo(() => {
    const map = new Map<string, { severity: Severity; hop: number }>();
    for (const hop of MOCK_CASCADE) {
      if (hop.hop > activeHop) continue;
      map.set(hop.nodeId, { severity: hop.severity, hop: hop.hop });
    }
    return map;
  }, [activeHop]);

  const nodes = useMemo<CircuitNode[]>(
    () =>
      layoutGraph(MOCK_GRAPH).map(({ node, position }) => {
        const hit = severityByNode.get(node.id);
        return {
          id: node.id,
          type: "circuit",
          position,
          data: {
            node,
            ...(hit ? { severity: hit.severity, hop: hit.hop } : {}),
          },
        };
      }),
    [severityByNode],
  );

  const edges = useMemo<Edge[]>(
    () =>
      MOCK_GRAPH.edges.map((edge) => {
        const from = severityByNode.get(edge.from);
        const to = severityByNode.get(edge.to);
        const active = Boolean(from && to);
        const color = active ? severityColor(to?.severity) : "#26262a";
        return {
          id: edge.id,
          source: edge.from,
          target: edge.to,
          animated: active,
          className: active ? `edge edge--${to?.severity ?? "HARD_CRASH"}` : "edge",
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
        };
      }),
    [severityByNode],
  );

  const selected = MOCK_GRAPH.nodes.find((node) => node.id === selectedId);
  const selectedHit = selectedId ? severityByNode.get(selectedId) : undefined;
  const snippet = selected ? MOCK_SNIPPETS[selected.id] : undefined;

  const run = useCallback(() => {
    setActiveHop(0);
    setPlaying(true);
  }, []);

  const reset = useCallback(() => {
    setPlaying(false);
    setActiveHop(0);
  }, []);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark" />
          <span className="brand__name">ChaosMap</span>
        </div>
        <div className="repo-pill">
          {MOCK_GRAPH.repo.name}
          <span>@ {MOCK_GRAPH.repo.commitSha}</span>
        </div>
        <div className="controls">
          <button type="button" className="btn btn--ghost" onClick={reset}>
            Reset
          </button>
          <span className="hop-meter">
            Hop {activeHop} / {maxHop}
          </span>
          <button type="button" className="btn btn--primary" onClick={run}>
            {playing ? "Tracing" : "Run cascade"}
          </button>
        </div>
      </header>

      <div className="body">
        <aside className="rail">
          <div className="rail__title">Break this</div>
          <div className="faults">
            {FAULTS.map((name) => (
              <button
                key={name}
                type="button"
                className={`fault ${fault === name ? "fault--active" : ""}`}
                onClick={() => {
                  setFault(name);
                  reset();
                }}
              >
                <span className="fault__name">{name}</span>
                <span className="fault__hops">{MOCK_CASCADE.length} hops</span>
              </button>
            ))}
          </div>
          <div className="legend">
            <div className="legend__title">Severity</div>
            {SEVERITIES.map((severity) => (
              <div key={severity} className="legend__row">
                <span className={`swatch swatch--${severity}`} />
                {severity.replace(/_/g, " ").toLowerCase()}
              </div>
            ))}
          </div>
        </aside>

        <main className="board">
          <div className="lanes">
            <span>Client / UI</span>
            <span>API and middleware</span>
            <span>Workers and queues</span>
            <span>Data and external</span>
          </div>
          <div className="canvas">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              fitView
              proOptions={{ hideAttribution: true }}
              onNodeClick={(_, node) => setSelectedId(node.id)}
              onPaneClick={() => setSelectedId(null)}
            >
              <Background variant={BackgroundVariant.Dots} gap={26} size={1} color="#232327" />
            </ReactFlow>
          </div>
        </main>

        <aside className={`drawer ${selected ? "drawer--open" : ""}`}>
          {selected ? (
            <>
              <div className="drawer__eyebrow">Evidence</div>
              <h2 className="drawer__title">{selected.name}</h2>
              <div className="drawer__ref">
                {selected.ref.file}:{selected.ref.startLine}-{selected.ref.endLine}
              </div>
              {selectedHit ? (
                <span className={`badge badge--${selectedHit.severity}`}>
                  {selectedHit.severity.replace(/_/g, " ")}
                </span>
              ) : (
                <span className="badge">Untriggered</span>
              )}
              <p className="drawer__mechanism">
                {snippet?.mechanism ?? "No cascade evidence for this node yet."}
              </p>
              <pre className="code">{snippet?.code ?? ""}</pre>
              <button type="button" className="btn btn--primary btn--block">
                Copy regression test
              </button>
            </>
          ) : (
            <div className="drawer__empty">Select a node to inspect evidence.</div>
          )}
        </aside>
      </div>
    </div>
  );
}

function severityColor(severity: Severity | undefined): string {
  switch (severity) {
    case "HARD_CRASH":
      return "#cf5f57";
    case "SILENT_CORRUPTION":
      return "#d9a441";
    case "GRACEFUL_DEGRADE":
      return "#6fae8f";
    default:
      return "#26262a";
  }
}
