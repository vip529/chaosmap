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
import { FAULTS } from "./faults";
import { layoutGraph } from "./layout";
import {
  REPLAY_BENCH,
  REPLAY_EVIDENCE,
  REPLAY_GRAPH,
  REPLAY_HOPS,
  REPLAY_MANIFEST,
  REPLAY_TEST_CODE,
} from "./replay";
import type { BenchResult, GraphNode, GraphView, Hop, Severity } from "./types";

interface CircuitNodeData extends Record<string, unknown> {
  node: GraphNode;
  severity?: Severity;
  hop?: number;
  dimmed?: boolean;
}

type CircuitNode = Node<CircuitNodeData, "circuit">;
type Origin = "replay" | "live";

const SEVERITIES: Severity[] = ["HARD_CRASH", "SILENT_CORRUPTION", "GRACEFUL_DEGRADE"];
const LIVE_REPOS = ["dub", "dub-smoke"];

function isGraphView(value: unknown): value is GraphView {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { nodes?: unknown; edges?: unknown; repo?: unknown };
  return (
    Array.isArray(candidate.nodes) &&
    Array.isArray(candidate.edges) &&
    typeof candidate.repo === "object" &&
    candidate.repo !== null
  );
}

function isHop(value: unknown): value is Hop {
  if (typeof value !== "object" || value === null) return false;
  const hop = value as Record<string, unknown>;
  return (
    typeof hop.nodeId === "string" &&
    typeof hop.hop === "number" &&
    typeof hop.severity === "string" &&
    typeof hop.mechanism === "string"
  );
}

interface SimulationArtifact {
  hops: Hop[];
  testCode: string | null;
}

function parseSimulation(value: unknown): SimulationArtifact | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as { hops?: unknown; regressionTest?: unknown };
  if (!Array.isArray(candidate.hops)) return null;
  let testCode: string | null = null;
  if (typeof candidate.regressionTest === "object" && candidate.regressionTest !== null) {
    const code = (candidate.regressionTest as { code?: unknown }).code;
    if (typeof code === "string") testCode = code;
  }
  return { hops: candidate.hops.filter(isHop), testCode };
}

async function fetchJson(path: string): Promise<unknown> {
  try {
    const response = await fetch(path);
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function parseBench(value: unknown): BenchResult | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as { scenarios?: unknown; summary?: unknown };
  if (!Array.isArray(candidate.scenarios) || typeof candidate.summary !== "object") return null;
  return value as BenchResult;
}

interface LiveArtifacts {
  graph: GraphView;
  hops: Hop[];
  testCode: string | null;
  bench: BenchResult | null;
}

async function fetchLiveArtifacts(): Promise<LiveArtifacts | null> {
  for (const repo of LIVE_REPOS) {
    const graph = await fetchJson(`/api/artifacts/chaosmap?repo=${repo}`);
    if (!isGraphView(graph)) continue;
    const simulation = parseSimulation(await fetchJson(`/api/artifacts/simulation?repo=${repo}`));
    const bench = parseBench(await fetchJson(`/api/artifacts/benchmark?repo=${repo}`));
    return {
      graph,
      hops: simulation?.hops ?? [],
      testCode: simulation?.testCode ?? null,
      bench,
    };
  }
  return null;
}

function isSourceExcerpt(value: unknown): value is { excerpt: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { excerpt?: unknown }).excerpt === "string"
  );
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function CircuitNodeView({ data }: NodeProps<CircuitNode>) {
  const { node, severity, hop, dimmed } = data;
  return (
    <div className={`node ${severity ? `node--${severity}` : ""} ${dimmed ? "node--dimmed" : ""}`}>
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
  const [fault, setFault] = useState<string>(FAULTS[0]?.id ?? "duplicate-webhook");
  const [graph, setGraph] = useState<GraphView>(REPLAY_GRAPH);
  const [hops, setHops] = useState<Hop[]>(REPLAY_HOPS);
  const [testCode, setTestCode] = useState<string | null>(REPLAY_TEST_CODE);
  const [bench, setBench] = useState<BenchResult | null>(REPLAY_BENCH);
  const [evidence, setEvidence] = useState<Record<string, string>>(REPLAY_EVIDENCE);
  const [origin, setOrigin] = useState<Origin>("replay");
  const [view, setView] = useState<"board" | "rag">("board");
  const [sourceExcerpt, setSourceExcerpt] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchLiveArtifacts().then((data) => {
      if (cancelled || !data) return;
      setGraph(data.graph);
      setHops(data.hops);
      setTestCode(data.testCode);
      setBench(data.bench);
      setEvidence({});
      setOrigin("live");
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const maxHop = hops.length > 0 ? Math.max(...hops.map((hop) => hop.hop)) : 0;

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
    for (const hop of hops) {
      if (hop.hop > activeHop) continue;
      map.set(hop.nodeId, { severity: hop.severity, hop: hop.hop });
    }
    return map;
  }, [hops, activeHop]);

  const hopByNode = useMemo(() => {
    const map = new Map<string, Hop>();
    for (const hop of hops) map.set(hop.nodeId, hop);
    return map;
  }, [hops]);

  const nodes = useMemo<CircuitNode[]>(
    () =>
      layoutGraph(graph).map(({ node, position }) => {
        const hit = severityByNode.get(node.id);
        return {
          id: node.id,
          type: "circuit",
          position,
          data: {
            node,
            ...(hit ? { severity: hit.severity, hop: hit.hop } : {}),
            ...(activeHop > 0 && !hit ? { dimmed: true } : {}),
          },
        };
      }),
    [graph, severityByNode, activeHop],
  );

  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => {
        const from = severityByNode.get(edge.from);
        const to = severityByNode.get(edge.to);
        const active = Boolean(from && to);
        const color = active ? severityColor(to?.severity) : "#26262a";
        return {
          id: edge.id,
          source: edge.from,
          target: edge.to,
          animated: active,
          className: active
            ? `edge edge--${to?.severity ?? "HARD_CRASH"}`
            : `edge ${activeHop > 0 ? "edge--dimmed" : ""}`,
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
        };
      }),
    [graph, severityByNode, activeHop],
  );

  const selected = graph.nodes.find((node) => node.id === selectedId);
  const selectedHit = selectedId ? severityByNode.get(selectedId) : undefined;
  const selectedHop = selectedId ? hopByNode.get(selectedId) : undefined;
  const evidenceRef = selectedHop?.ref ?? selected?.ref;
  const evidenceCode = sourceExcerpt ?? (selectedId ? evidence[selectedId] : undefined) ?? "";
  const mechanism = selectedHop?.mechanism ?? "No cascade evidence for this node.";

  useEffect(() => {
    if (selectedId === null || origin !== "live") {
      setSourceExcerpt(null);
      return;
    }
    const node = graph.nodes.find((candidate) => candidate.id === selectedId);
    if (!node) return;
    const ref = hopByNode.get(selectedId)?.ref ?? node.ref;
    const params = new URLSearchParams({
      repo: graph.repo.name,
      file: ref.file,
      start: String(ref.startLine),
      end: String(ref.endLine),
    });
    let cancelled = false;
    void fetchJson(`/api/source?${params.toString()}`).then((data) => {
      if (cancelled) return;
      setSourceExcerpt(isSourceExcerpt(data) ? data.excerpt : null);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedId, origin, graph, hopByNode]);

  const run = useCallback(() => {
    if (maxHop === 0) return;
    setActiveHop(0);
    setPlaying(true);
  }, [maxHop]);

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
          {graph.repo.name}
          <span>@ {graph.repo.commitSha.slice(0, 7)}</span>
        </div>
        <div className={`origin origin--${origin}`}>
          {origin === "replay" ? "offline replay" : "live artifacts"}
        </div>
        <div className="segmented">
          <button
            type="button"
            className={`segmented__item ${view === "board" ? "segmented__item--active" : ""}`}
            onClick={() => setView("board")}
          >
            Board
          </button>
          <button
            type="button"
            className={`segmented__item ${view === "rag" ? "segmented__item--active" : ""}`}
            onClick={() => setView("rag")}
          >
            RAG vs model
          </button>
        </div>
        <div className="controls">
          <button type="button" className="btn btn--ghost" onClick={reset}>
            Reset
          </button>
          <span className="hop-meter">
            Hop {activeHop} / {maxHop}
          </span>
          <button type="button" className="btn btn--primary" onClick={run} disabled={maxHop === 0}>
            {playing ? "Tracing" : "Run cascade"}
          </button>
        </div>
      </header>

      <div className="body">
        <aside className="rail">
          <div className="rail__title">Break this</div>
          <div className="faults">
            {FAULTS.map((option) => (
              <button
                key={option.id}
                type="button"
                disabled={!option.supported}
                title={option.reason ?? ""}
                className={`fault ${fault === option.id ? "fault--active" : ""} ${
                  option.supported ? "" : "fault--disabled"
                }`}
                onClick={() => {
                  setFault(option.id);
                  reset();
                }}
              >
                <span className="fault__name">{option.id}</span>
                <span className="fault__hops">
                  {option.supported ? `${hops.length} hops` : "no replay"}
                </span>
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
          {origin === "replay" ? (
            <div className="provenance">
              <div className="provenance__count">
                {REPLAY_MANIFEST.requests.total} saved requests
              </div>
              <div>
                map {REPLAY_MANIFEST.requests.map.attempts} (
                {REPLAY_MANIFEST.requests.map.repairs} repair), simulate{" "}
                {REPLAY_MANIFEST.requests.simulate.attempts}
              </div>
              <div>Model output is not ground truth.</div>
            </div>
          ) : null}
        </aside>

        <main className="board">
          {view === "board" ? (
            <>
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
                  onNodeClick={(_, node) => setSelectedId(node.id)}
                  onPaneClick={() => setSelectedId(null)}
                >
                  <Background variant={BackgroundVariant.Dots} gap={26} size={1} color="#232327" />
                </ReactFlow>
              </div>
            </>
          ) : (
            <section className="bench">
              <div className="bench__head">
                <div>
                  <div className="bench__eyebrow">Source-backed comparison</div>
                  <h2 className="bench__title">BM25 retrieval vs model reasoning</h2>
                </div>
                {bench ? (
                  <div className="bench__stats">
                    <div className="bench__stat">
                      <strong>{formatPercent(bench.summary.avgRetrievalRecall)}</strong>
                      <span>BM25 retrieval coverage</span>
                    </div>
                    <div className="bench__stat">
                      <strong>
                        {bench.summary.avgReasoningRecall === null
                          ? "pending"
                          : formatPercent(bench.summary.avgReasoningRecall)}
                      </strong>
                      <span>
                        Model reasoning, {bench.summary.measuredScenarios}/{bench.summary.scenarios}{" "}
                        scenarios
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>

              {bench ? (
                <>
                  <div className="bench__note">
                    {bench.groundTruth.reviewed
                      ? "Ground truth reviewed."
                      : "Ground truth is curated from source inspection and is pending owner review."}{" "}
                    Model output is never used as ground truth.
                  </div>
                  {bench.scenarios.map((scenario) => (
                    <div key={scenario.id} className="bench__card">
                      <div className="bench__probe">{scenario.id}</div>
                      <div className="bench__meta">
                        query: {scenario.query} | top {bench.topK} chunks
                      </div>
                      <div className="bench__table">
                        <div className="bench__tr bench__tr--head">
                          <span>Expected file</span>
                          <span>BM25</span>
                          <span>Model</span>
                        </div>
                        {scenario.expected.map((row) => (
                          <div key={`${row.file}:${row.startLine}`} className="bench__tr">
                            <span className="bench__node">
                              {row.file}:{row.startLine}
                              <em>{row.reason}</em>
                            </span>
                            <span className={row.ragRetrieved ? "bench__ok" : "bench__miss"}>
                              {row.ragRetrieved ? "hit" : "miss"}
                            </span>
                            <span
                              className={
                                row.modelCited === null
                                  ? "bench__pending"
                                  : row.modelCited
                                    ? "bench__ok"
                                    : "bench__miss"
                              }
                            >
                              {row.modelCited === null
                                ? "pending"
                                : row.modelCited
                                  ? "hit"
                                  : "miss"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </>
              ) : (
                <div className="bench__empty">
                  No benchmark artifact yet. Run `chaosmap bench` against a simulation.
                </div>
              )}
            </section>
          )}
        </main>

        <aside className={`drawer ${selected ? "drawer--open" : ""}`}>
          {selected ? (
            <>
              <div className="drawer__eyebrow">Evidence</div>
              <h2 className="drawer__title">{selected.name}</h2>
              <div className="drawer__ref">
                {evidenceRef
                  ? `${evidenceRef.file}:${evidenceRef.startLine}-${evidenceRef.endLine}`
                  : ""}
              </div>
              {selectedHit ? (
                <span className={`badge badge--${selectedHit.severity}`}>
                  {selectedHit.severity.replace(/_/g, " ")}
                </span>
              ) : (
                <span className="badge">Untriggered</span>
              )}
              <p className="drawer__mechanism">{mechanism}</p>
              <pre className="code">{evidenceCode}</pre>
              <button
                type="button"
                className="btn btn--primary btn--block"
                disabled={!testCode}
                onClick={() => {
                  if (testCode) void navigator.clipboard.writeText(testCode);
                }}
              >
                {testCode ? "Copy regression test" : "No regression test"}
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
