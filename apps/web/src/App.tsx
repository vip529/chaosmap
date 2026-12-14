import { useRef, useCallback, useEffect, useMemo, useState } from "react";
import {
  Controls,
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { scenarioConsequences, stepConsequence, type Origin } from "./copy";
import { layoutGraph, layoutCascade } from "./layout";
import {
  REPLAY_BENCH,
  REPLAY_EVIDENCE,
  REPLAY_GRAPH,
  REPLAY_HOPS,
  REPLAY_MANIFEST,
  REPLAY_MAP_TOKENS,
  REPLAY_SCENARIOS,
  REPLAY_TEST_CODE,
} from "./replay";
import type {
  BenchResult,
  BenchScenarioView,
  GraphNode,
  GraphView,
  Hop,
  NodeType,
  Severity,
} from "./types";

interface CircuitNodeData extends Record<string, unknown> {
  node: GraphNode;
  severity?: Severity;
  step?: number;
  dimmed?: boolean;
  selected?: boolean;
  summary?: string;
  branched?: boolean;
  current?: boolean;
}

type CircuitNode = Node<CircuitNodeData, "circuit">;
type StepNode = Node<CircuitNodeData, "step">;

const LIVE_REPOS = ["mine", "dub", "dub-smoke"];

const SEVERITY_WORD: Record<Severity, string> = {
  HARD_CRASH: "Stops working",
  SILENT_CORRUPTION: "Data can be wrong",
  GRACEFUL_DEGRADE: "Slower, still serving",
};

const SEVERITY_MARK: Record<Severity, string> = {
  HARD_CRASH: "×",
  SILENT_CORRUPTION: "!",
  GRACEFUL_DEGRADE: "≈",
};

const TYPE_WORD: Record<NodeType, string> = {
  client: "Browser",
  api_route: "Endpoint",
  middleware: "Request layer",
  auth_guard: "Sign-in check",
  worker: "Background job",
  queue: "Queue",
  database: "Database",
  table: "Data table",
  cache: "Cache",
  webhook: "Webhook",
  external_service: "Outside service",
};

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
  commit: string;
  fault: string;
  hops: Hop[];
  testCode: string | null;
}

function parseSimulation(value: unknown): SimulationArtifact | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as { hops?: unknown; regressionTest?: unknown; chaosmapCommit?: unknown;
    trigger?: { kind?: string; input?: unknown } };
  if (typeof candidate.chaosmapCommit !== "string" || typeof candidate.trigger?.input !== "string") return null;
  if (!Array.isArray(candidate.hops)) return null;
  let testCode: string | null = null;
  if (typeof candidate.regressionTest === "object" && candidate.regressionTest !== null) {
    const code = (candidate.regressionTest as { code?: unknown }).code;
    if (typeof code === "string") testCode = code;
  }
  if (!candidate.hops.length || !candidate.hops.every(isHop)) return null;
  return { hops: candidate.hops, testCode, commit: candidate.chaosmapCommit,
    fault: candidate.trigger.kind === "diff" ? "Code change" : candidate.trigger.input };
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
  fault: string;
  graph: GraphView;
  hops: Hop[];
  testCode: string | null;
  bench: BenchResult | null;
}

async function fetchLiveArtifacts(): Promise<LiveArtifacts | null> {
  const available = await fetchJson("/api/artifacts/available");
  if (!Array.isArray(available)) return null;
  for (const repo of LIVE_REPOS.filter((name) => available.includes(name))) {
    const graph = await fetchJson(`/api/artifacts/chaosmap?repo=${repo}`);
    if (!isGraphView(graph)) continue;
    const simulation = parseSimulation(await fetchJson(`/api/artifacts/simulation?repo=${repo}`));
    if (!simulation || simulation.commit !== graph.repo.commitSha) continue;
    const bench = parseBench(await fetchJson(`/api/artifacts/benchmark?repo=${repo}`));
    return {
      graph,
      fault: simulation.fault,
      hops: simulation.hops,
      testCode: simulation.testCode,
      bench: bench?.commitSha === graph.repo.commitSha && bench.repo === graph.repo.name ? bench : null,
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

function useIsPhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia("(max-width: 940px)").matches);
  useEffect(() => {
    const mql = window.matchMedia("(max-width: 940px)");
    const onChange = () => setPhone(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return phone;
}

function Outcome({ severity }: { severity: Severity }) {
  return (
    <span className={`outcome outcome--${severity}`}>
      <span className="outcome__mark" aria-hidden="true">
        {SEVERITY_MARK[severity]}
      </span>
      {SEVERITY_WORD[severity]}
    </span>
  );
}

const symbols = [
  "M3 5h18v14H3z M3 6l9 7 9-7",
  "M9 5L2 12l7 7m6-14 7 7-7 7",
  "M4 18v-5m7 5V5m7 13V9",
  "M5 4h14v16H5z M9 9h6m-6 5h4",
  "M5 7h14v14H5z M9 7V3h6v4 M9 12h6m-6 4h3",
  "M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5",
  "M12 3a9 9 0 1 0 .01 0 M6 6l12 12",
];
function StepNodeView({ data }: NodeProps<StepNode>) {
  const i = (data.step ?? 1) - 1;
  const reverse = Math.floor(i / 4) % 2 === 1;
  return (
    <div
      data-tone={i % 7}
      className={`step-node ${data.dimmed ? "step-node--quiet" : ""} ${data.current || data.selected ? "step-node--selected" : ""}`}
    >
      <Handle
        type="target"
        position={data.branched ? Position.Left : i % 4 === 0 ? Position.Top : reverse ? Position.Right : Position.Left}
        className="handle"
      />
      <div className="step-node__head">
        <svg
          width="36"
          height="36"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={symbols[i % 7]} />
        </svg>
        <span className="step-node__index">Step {data.step}</span>
      </div>
      <div className="step-node__name">{data.summary}</div>
      <div className="component">{data.node.name}</div>
      <Handle
        type="source"
        position={data.branched ? Position.Right : i % 4 === 3 ? Position.Bottom : reverse ? Position.Left : Position.Right}
        className="handle"
      />
    </div>
  );
}

function CircuitNodeView({ data }: NodeProps<CircuitNode>) {
  const { node, severity, step, dimmed } = data;
  return (
    <div className={`node ${dimmed ? "node--dimmed" : ""} ${severity ? `node--${severity}` : ""}`}>
      <Handle type="target" position={Position.Left} className="handle" />
      <div className="node__top">
        <span className="node__dot" />
        <span className="node__type">{TYPE_WORD[node.type]}</span>
        {step ? <span className="node__hop">{step}</span> : null}
      </div>
      <div className="node__name">{node.name}</div>
      <div className="node__ref">
        {node.ref.file.split("/").slice(-2).join("/")}:{node.ref.startLine}
      </div>
      <Handle type="source" position={Position.Right} className="handle" />
    </div>
  );
}

const pathNodeTypes = { step: StepNodeView };
const circuitNodeTypes = { circuit: CircuitNodeView };

function PathBoard({
  hops,
  graph,
  activeStep,
  selectedStep,
  playing,
  consequences,
  onSelect,
}: {
  hops: Hop[];
  graph: GraphView;
  activeStep: number;
  selectedStep: number | null;
  playing: boolean;
  consequences: readonly string[] | null;
  onSelect: (step: number) => void;
}) {
  const { setViewport } = useReactFlow();
  const area = useRef<HTMLDivElement>(null);

  const { positions, parents, branched } = useMemo(() => layoutCascade(hops), [hops]);
  const nodes = useMemo<StepNode[]>(() => {
    const summaries = consequences;
    return hops.map((hop, index) => {
      const node = graph.nodes.find((candidate) => candidate.id === hop.nodeId);
      const reached = activeStep === 0 || hop.hop <= activeStep;
      return {
        id: `step-${hop.hop}`,
        type: "step",
        position: positions[index] ?? { x: 0, y: index * 136 },
        data: {
          node:
            node ??
            ({
              id: hop.nodeId,
              type: "api_route",
              name: hop.nodeId,
              ref: hop.ref ?? { file: "", startLine: 1, endLine: 1 },
            } satisfies GraphNode),
          severity: hop.severity,
          step: hop.hop,
          branched,
          summary: summaries?.[index] ?? hop.mechanism,
          current: activeStep === hop.hop,
          ...(reached ? {} : { dimmed: true }),
          ...(selectedStep === hop.hop ? { selected: true } : {}),
        },
      };
    });
  }, [hops, graph, activeStep, selectedStep, positions, branched, consequences]);

  const edges = useMemo<Edge[]>(
    () =>
      hops.flatMap((hop, index) => (parents[index] ?? []).map(parent => {
        const reached = activeStep === 0 || hop.hop <= activeStep;
        return {
          id: `edge-${parent}-${hop.hop}`,
          source: `step-${parent}`,
          target: `step-${hop.hop}`,
          type: "smoothstep",
          animated: reached && playing,
          className: reached ? "edge edge--path" : "edge edge--quiet",
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: reached ? "#b8683b" : "#bdbbae",
            width: 12,
            height: 12,
          },
        };
      })),
    [hops, parents, activeStep, playing],
  );

  useEffect(() => {
    const el = area.current;
    if (!el || !nodes.length) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      const right = Math.max(...nodes.map((n) => n.position.x)) + 235;
      const bottom = Math.max(...nodes.map((n) => n.position.y)) + 166;
      const zoom = Math.min((width - 54) / right, (height - 54) / bottom, 1.14);
      if (zoom <= 0) return;
      if (zoom < 0.72) {
        const focus = nodes.find((n) => n.data.step === (selectedStep ?? (activeStep || 1))) ?? nodes[0]!;
        void setViewport(
          {
            x: width / 2 - (focus.position.x + 117) * 0.72,
            y: height / 2 - (focus.position.y + 83) * 0.72,
            zoom: 0.72,
          },
          { duration: 450 },
        );
        return;
      }
      const offset = selectedStep ? (selectedStep <= 4 ? 12 : -12) : 0;
      void setViewport({
        x: (width - right * zoom) / 2,
        y: (height - bottom * zoom) / 2 + offset,
        zoom,
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [setViewport, selectedStep, activeStep, nodes]);

  return (
    <div ref={area} style={{ height: "100%" }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={pathNodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        minZoom={0.3}
        onNodeClick={(_, node) => onSelect(Number(node.id.replace("step-", "")))}
      >
        <Background variant={BackgroundVariant.Dots} gap={21} size={1} color="#c6c4b9" />
      </ReactFlow>
    </div>
  );
}

function PathStage(props: {
  hops: Hop[];
  graph: GraphView;
  activeStep: number;
  selectedStep: number | null;
  playing: boolean;
  consequences: readonly string[] | null;
  onSelect: (step: number) => void;
}) {
  return (
    <ReactFlowProvider>
      <PathBoard {...props} />
    </ReactFlowProvider>
  );
}

function ArchitectureBoard({
  graph,
  hops,
  activeStep,
  onSelect,
}: {
  graph: GraphView;
  hops: Hop[];
  activeStep: number;
  onSelect: (step: number) => void;
}) {
  const [focus, setFocus] = useState("");
  const severityByNode = useMemo(() => {
    const map = new Map<string, { severity: Severity; step: number }>();
    for (const hop of hops) {
      if (activeStep > 0 && hop.hop > activeStep) continue;
      map.set(hop.nodeId, { severity: hop.severity, step: hop.hop });
    }
    return map;
  }, [hops, activeStep]);

  const nodes = useMemo<CircuitNode[]>(
    () =>
      layoutGraph(graph).map(({ node, position }) => {
        const hit = severityByNode.get(node.id);
        return {
          id: node.id,
          type: "circuit",
          className: focus === node.id ? "located" : "",
          position,
          data: {
            node,
            ...(hit ? { severity: hit.severity, step: hit.step } : {}),
            ...(activeStep > 0 && !hit ? { dimmed: true } : {}),
          },
        };
      }),
    [graph, severityByNode, activeStep, focus],
  );

  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => {
        const to = severityByNode.get(edge.to);
        const from = severityByNode.get(edge.from);
        const active = Boolean(from && to);
        return {
          id: edge.id,
          source: edge.from,
          target: edge.to,
          animated: active,
          className: active
            ? `edge edge--${to?.severity ?? "HARD_CRASH"}`
            : `edge ${activeStep > 0 ? "edge--dimmed" : ""}`,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: active ? severityColor(to?.severity) : "#2a3431",
            width: 12,
            height: 12,
          },
        };
      }),
    [graph, severityByNode, activeStep, focus],
  );

  const [flow, setFlow] = useState<import("@xyflow/react").ReactFlowInstance<CircuitNode, Edge> | null>(
    null,
  );
  const center = useCallback(
    (id: string) => {
      const found = layoutGraph(graph).find((n) => n.node.id === id);
      if (!flow || !found) return;
      setFocus(id);
      void flow.setCenter(found.position.x + 115, found.position.y + 49, {
        zoom: 1,
        duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200,
      });
    },
    [flow, graph],
  );
  const id = hops[Math.max(0, activeStep - 1)]?.nodeId ?? nodes[0]?.id;
  useEffect(() => {
    if (id) center(id);
  }, [id, center]);
  return (
    <>
      <select
        className="locate"
        aria-label="Find a component"
        value={focus}
        onChange={(e) => center(e.target.value)}
      >
        {nodes.map((n) => (
          <option key={n.id} value={n.id}>
            {n.data.node.name}
          </option>
        ))}
      </select>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={circuitNodeTypes}
        onInit={setFlow}
        minZoom={0.1}
        nodesDraggable={false}
        nodesConnectable={false}
        onNodeClick={(_, node) => {
          const hit = severityByNode.get(node.id);
          if (hit) onSelect(hit.step);
          else center(node.id);
        }}
      >
        <Controls showInteractive={false} />
        <Background variant={BackgroundVariant.Dots} gap={26} size={1} color="#c6c4b9" />
      </ReactFlow>
    </>
  );
}

function EvidencePanel({
  hop,
  node,
  code,
  testCode,
  consequenceText,
  evidenceState,
  onClose,
}: {
  hop: Hop;
  node: GraphNode | undefined;
  code: string;
  testCode: string | null;
  consequenceText: string;
  evidenceState: { label: string; detail: string } | undefined;
  onClose: () => void;
}) {
  return (
    <aside className="evidence" aria-label={`Source for step ${hop.hop}`}>
      <div className="evidence__head">
        <span className="evidence__step">Step {hop.hop}</span>
        <button
          type="button"
          className="icon-btn icon-btn--small"
          onClick={onClose}
          aria-label="Close source panel"
        >
          ×
        </button>
      </div>
      <h2 className="evidence__title">{node?.name ?? hop.nodeId}</h2>
      <div className="evidence__ref">
        {hop.ref ? `${hop.ref.file}:${hop.ref.startLine}-${hop.ref.endLine}` : "No saved location"}
      </div>
      <Outcome severity={hop.severity} />
      {evidenceState ? (
        <div className="evidence__state">
          <span>{evidenceState.label}</span>
          <em>{evidenceState.detail}</em>
        </div>
      ) : null}
      <div className="evidence__lineage">
        {hop.effect ? <span>{hop.effect}</span> : null}
        {hop.predecessors && hop.predecessors.length > 0 ? (
          <span>follows step {hop.predecessors.join(", ")}</span>
        ) : null}
        {hop.branch ? <span>{hop.branch} branch</span> : null}
        {hop.terminal ? <span>terminal</span> : null}
        {hop.guardCondition ? <span>guard: {hop.guardCondition}</span> : null}
      </div>
      <p className="evidence__consequence">{consequenceText}</p>
      {code ? (
        <pre className="source-lines">{code}</pre>
      ) : (
        <p className="evidence__empty">No saved source lines for this step.</p>
      )}
      {testCode ? (
        <button
          type="button"
          className="quiet-btn evidence__copy"
          onClick={() => void navigator.clipboard.writeText(testCode)}
        >
          Copy regression test
        </button>
      ) : null}
    </aside>
  );
}

function ScenarioRow({ scenario }: { scenario: BenchScenarioView }) {
  const hits = scenario.expected.filter((row) => row.modelCited === true).length;
  return (
    <div className="compare-row">
      <span className="compare-row__name">{scenario.id}</span>
      <span className="compare-row__metric">
        search {scenario.expected.filter((row) => row.ragRetrieved).length}/{scenario.expected.length}
      </span>
      <span className="compare-row__metric">
        {scenario.modelStatus === "pending"
          ? "model not measured"
          : `model ${hits}/${scenario.expected.length}`}
      </span>
    </div>
  );
}

function ComparePanel({ bench, source, onClose }: { source: string; bench: BenchResult | null; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const measured = bench?.scenarios.filter((scenario) => scenario.modelStatus === "measured") ?? [];
  const pending = bench?.scenarios.filter((scenario) => scenario.modelStatus === "pending") ?? [];

  return (
    <div className="compare-backdrop" onClick={onClose}>
      <div
        className="compare"
        role="dialog"
        aria-modal="true"
        aria-labelledby="compare-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="compare__head">
          <h2 id="compare-title" className="compare__title">
            Compare results
          </h2>
          <button
            type="button"
            className="icon-btn icon-btn--small"
            onClick={onClose}
            aria-label="Close comparison"
          >
            ×
          </button>
        </div>
        {bench ? (
          <>
            <div className="compare__metrics">
              <div className="compare__metric">
                <strong>{formatPercent(bench.summary.avgRetrievalRecall)}</strong>
                <span>of expected files found by search</span>
              </div>
              <div className="compare__metric">
                <strong>
                  {bench.summary.measuredScenarios} of {bench.summary.scenarios}
                </strong>
                <span>scenarios tested with Savant</span>
              </div>
            </div>
            <p className="compare__note">
              Expected files come from reading the source. The model's output is scored against them,
              never the reverse.
              {bench.groundTruth.reviewed ? "" : " These expectations are pending owner review."}
            </p>
            <div className="compare__list">
              {measured.map((scenario) => (
                <ScenarioRow key={scenario.id} scenario={scenario} />
              ))}
            </div>
            {pending.length > 0 ? (
              <details className="compare__pending">
                <summary>{pending.length} scenarios not measured yet</summary>
                <div className="compare__list">
                  {pending.map((scenario) => (
                    <ScenarioRow key={scenario.id} scenario={scenario} />
                  ))}
                </div>
              </details>
            ) : null}
          </>
        ) : (
          <p className="compare__note">No saved comparison for this run.</p>
        )}
        <div className="compare__foot">{source}</div>
      </div>
    </div>
  );
}

function millions(tokens: number): string {
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

function AddRepo({
  live,
  onClose,
  onStarted,
}: {
  live: boolean;
  onClose: () => void;
  onStarted: (id: string, repo: string) => void;
}) {
  const [source, setSource] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const submit = async () => {
    setSending(true);
    setError(null);
    const response = await fetch("/api/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source }),
    }).catch(() => null);
    const data = (await response?.json().catch(() => null)) as { id?: string; repo?: string; error?: string } | null;
    setSending(false);
    if (!response?.ok || !data?.id || !data.repo) {
      setError(data?.error ?? "Adding a repository needs the ChaosMap dev server.");
      return;
    }
    onStarted(data.id, data.repo);
  };
  return (
    <div className="compare-backdrop" onClick={onClose}>
      <form
        className="compare add-repo"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-title"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="compare__head">
          <h2 id="add-title" className="compare__title">
            Add a repository
          </h2>
          <button type="button" className="icon-btn icon-btn--small" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <p className="compare__note">
          Paste a public GitHub URL or the full path of a Git folder on this computer. Savant reads the whole codebase
          once to map it. That takes a few minutes and uses your SubQ credits.
        </p>
        <label className="own__label" htmlFor="add-source">
          GitHub URL or folder
        </label>
        <input
          id="add-source"
          className="own__input"
          value={source}
          placeholder="https://github.com/owner/repo"
          onChange={(event) => setSource(event.target.value)}
          autoFocus
        />
        {error ? <p className="own__error">{error}</p> : null}
        {!live ? <p className="own__error">Add SUBQ_API_KEY to .env first.</p> : null}
        <div className="add-repo__actions">
          <button type="button" className="quiet-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="action" disabled={!live || sending || source.trim().length < 3}>
            {sending ? "Starting" : "Map repository"}
          </button>
        </div>
      </form>
    </div>
  );
}

interface TraceCapabilities {
  live: boolean;
  repos: string[];
}

interface TraceJobView {
  id: string;
  kind: "trace" | "map";
  repo: string;
  status: "running" | "done" | "failed";
  line: string;
}

function lastUsefulLine(log: unknown): string {
  if (!Array.isArray(log)) return "";
  const lines = log.filter((line): line is string => typeof line === "string");
  return lines[lines.length - 1] ?? "";
}

export default function App() {
  const isPhone = useIsPhone();
  const [playing, setPlaying] = useState(false);
  const [activeStep, setActiveStep] = useState(0);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [mode, setMode] = useState<"path" | "architecture">("path");
  const [compareOpen, setCompareOpen] = useState(false);
  const [fault, setFault] = useState("duplicate-webhook");
  const [graph, setGraph] = useState<GraphView>(REPLAY_GRAPH);
  const [hops, setHops] = useState<Hop[]>(REPLAY_HOPS);
  const [testCode, setTestCode] = useState<string | null>(REPLAY_TEST_CODE);
  const [bench, setBench] = useState<BenchResult | null>(REPLAY_BENCH);
  const [evidence, setEvidence] = useState<Record<string, string>>(REPLAY_EVIDENCE);
  const [origin, setOrigin] = useState<Origin>("replay");
  const [sourceExcerpt, setSourceExcerpt] = useState<string | null>(null);
  const [scenarioId, setScenarioId] = useState("duplicate-webhook");
  const [addOpen, setAddOpen] = useState(false);
  const [caps, setCaps] = useState<TraceCapabilities | null>(null);
  const [traceRepo, setTraceRepo] = useState("");
  const [question, setQuestion] = useState("");
  const [job, setJob] = useState<TraceJobView | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);
  const scenario = REPLAY_SCENARIOS.find((candidate) => candidate.id === scenarioId) ?? REPLAY_SCENARIOS[0]!;
  const consequences = origin === "replay" ? scenario.consequences : scenarioConsequences(hops, fault);

  useEffect(() => {
    let cancelled = false;
    void fetchLiveArtifacts().then((data) => {
      if (cancelled || !data) return;
      setFault(data.fault);
      if (data.fault !== "duplicate-webhook") setQuestion(data.fault);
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

  useEffect(() => {
    void fetchJson("/api/trace/capabilities").then((data) => {
      if (!data || typeof data !== "object") return;
      const value = data as Partial<TraceCapabilities>;
      const repos = Array.isArray(value.repos) ? value.repos.filter((repo): repo is string => typeof repo === "string") : [];
      setCaps({ live: value.live === true, repos });
      setTraceRepo(repos[0] ?? "");
    });
  }, []);

  useEffect(() => {
    if (!job || job.status !== "running") return;
    const timer = setInterval(() => {
      void fetchJson(`/api/trace/${job.id}`).then(async (data) => {
        if (!data || typeof data !== "object") return;
        const value = data as { status?: TraceJobView["status"]; log?: unknown };
        const status = value.status ?? "running";
        setJob({ ...job, status, line: lastUsefulLine(value.log) });
        if (status === "failed") {
          setTraceError(`That did not finish: ${lastUsefulLine(value.log) || "see the terminal running ChaosMap"}`);
          return;
        }
        if (status !== "done") return;
        if (job.kind === "map") {
          const nextCaps = await fetchJson("/api/trace/capabilities");
          const repos = (nextCaps as Partial<TraceCapabilities> | null)?.repos;
          setCaps({ live: true, repos: Array.isArray(repos) ? repos : [job.repo] });
          setTraceRepo(job.repo);
          setTraceError(`${job.repo} is mapped. Describe a failure and select Trace.`);
          setJob(null);
          return;
        }
        const nextGraph = await fetchJson(`/api/artifacts/chaosmap?repo=${job.id}`);
        const simulation = parseSimulation(await fetchJson(`/api/artifacts/simulation?repo=${job.id}`));
        if (!isGraphView(nextGraph) || !simulation) {
          setTraceError("The trace finished but its result could not be read.");
          return;
        }
        setPlaying(false);
        setActiveStep(0);
        setSelectedStep(null);
        setMode("path");
        setFault(question.trim());
        setGraph(nextGraph);
        setHops(simulation.hops);
        setTestCode(simulation.testCode);
        setBench(null);
        setEvidence({});
        setOrigin("live");
        setJob(null);
      });
    }, 2000);
    return () => clearInterval(timer);
  }, [job, question]);

  const busy = job?.status === "running";

  const runTrace = async () => {
    setTraceError(null);
    const response = await fetch("/api/trace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repo: traceRepo, fault: question }),
    }).catch(() => null);
    const data = (await response?.json().catch(() => null)) as { id?: string; error?: string } | null;
    if (!response?.ok || !data?.id) {
      setTraceError(data?.error ?? "Live tracing needs the ChaosMap dev server.");
      return;
    }
    setJob({ id: data.id, kind: "trace", repo: traceRepo, status: "running", line: "" });
  };

  const maxStep = hops.length > 0 ? Math.max(...hops.map((hop) => hop.hop)) : 0;
  const hopAt = useCallback((step: number) => hops.find((hop) => hop.hop === step), [hops]);
  const selectedHop = selectedStep === null ? undefined : hopAt(selectedStep);
  const selectedNode = selectedHop
    ? graph.nodes.find((candidate) => candidate.id === selectedHop.nodeId)
    : undefined;
  const activeHop = activeStep > 0 ? hopAt(activeStep) : undefined;
  const evidenceCode = sourceExcerpt ?? (selectedHop ? evidence[selectedHop.nodeId] : undefined) ?? "";

  const stepStates = useMemo(() => {
    const edges = new Set(graph.edges.map((edge) => `${edge.from}->${edge.to}`));
    const map = new Map<number, { label: string; detail: string }>();
    const { parents } = layoutCascade(hops);
    const byStep = new Map(hops.map(hop => [hop.hop, hop.nodeId]));
    hops.forEach((hop, index) => {
      const hasEdge = parents[index]?.every(parent => edges.has(`${byStep.get(parent)}->${hop.nodeId}`));
      const detail =
        index === 0
          ? "Entry step; there is no upstream transition to validate."
          : hasEdge
            ? "The map has a directed edge, but that alone is not source support."
            : "At least one incoming step has no confirmed map edge.";
      map.set(hop.hop, { label: "Predicted", detail });
    });
    return map;
  }, [graph, hops]);

  useEffect(() => {
    if (!playing) return;
    if (activeStep >= maxStep) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setActiveStep((step) => Math.min(step + 1, maxStep)), 1600);
    return () => clearTimeout(timer);
  }, [playing, activeStep, maxStep]);

  useEffect(() => {
    if (selectedStep === null || origin !== "live" || !selectedHop?.ref) {
      setSourceExcerpt(null);
      return;
    }
    const ref = selectedHop.ref;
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
  }, [selectedStep, origin, graph, selectedHop]);

  const trace = () => {
    setSelectedStep(null);
    if (activeStep === 0 || activeStep >= maxStep) setActiveStep(1);
    setPlaying(true);
  };

  useEffect(() => {
    if (!isPhone || !activeStep || mode !== "path") return;
    document.querySelector(".sequence__row--now")?.scrollIntoView({ block: "nearest" });
  }, [activeStep, isPhone, mode]);

  const chooseScenario = (id: string) => {
    const next = REPLAY_SCENARIOS.find((candidate) => candidate.id === id);
    if (!next) return;
    setPlaying(false);
    setActiveStep(0);
    setSelectedStep(null);
    setScenarioId(id);
    setFault(id);
    setOrigin("replay");
    setGraph(REPLAY_GRAPH);
    setBench(REPLAY_BENCH);
    setHops(next.hops);
    setTestCode(next.testCode);
    setEvidence(next.evidence);
  };

  const reset = () => {
    setPlaying(false);
    setActiveStep(0);
    setSelectedStep(null);
  };

  const stepBy = (delta: number) => {
    setPlaying(false);
    setSelectedStep(null);
    const base = activeStep;
    setActiveStep(Math.max(1, Math.min(maxStep, base + delta)));
  };

  const selectStep = (step: number) => {
    setPlaying(false);
    setActiveStep(step);
    setSelectedStep(step);
  };

  const actionLabel =
    activeStep === 0 ? "Play" : playing ? "Pause" : activeStep >= maxStep ? "Replay" : "Resume";

  return (
    <div className={selectedHop ? "app inspecting" : "app"}>
      <header className="topbar">
        <div className="brand">
          <svg width="34" height="34" viewBox="0 0 32 32" aria-hidden="true">
            <path
              stroke="#22231f"
              strokeWidth="3"
              fill="none"
              d="M6 8h7q3 0 3 3v10q0 3 3 3h7M6 24h4q2 0 4-4l5-10q1-2 3-2h4"
            />
            {[
              [6, 8],
              [26, 8],
              [6, 24],
              [26, 24],
            ].map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r="4" fill={i === 1 ? "#ff7026" : "#22231f"} />
            ))}
          </svg>
          <span className="brand__name">ChaosMap</span>
        </div>
        <div className="topbar__meta">
          <span className="replay">
            <span className="replay__dot" aria-hidden="true" />
            {origin === "replay" ? "Saved replay" : "Local run"}
          </span>
          <button
            type="button"
            className="quiet-btn"
            onClick={() => {
              setPlaying(false);
              setCompareOpen(true);
            }}
          >
            Compare results
          </button>
        </div>
      </header>

      <main className="main">
        <div className="intro">
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) void runTrace();
            }}
          >
            <div className="composer__field composer__field--repo">
              <label className="composer__label" htmlFor="repo">
                Repository
              </label>
              <select
                id="repo"
                className="composer__select"
                value={traceRepo || "__none"}
                disabled={busy}
                onChange={(event) => {
                  if (event.target.value === "__add") {
                    setAddOpen(true);
                    return;
                  }
                  setTraceRepo(event.target.value);
                }}
              >
                {caps && caps.repos.length > 0 ? (
                  caps.repos.map((repo) => (
                    <option key={repo} value={repo}>
                      {repo}
                    </option>
                  ))
                ) : (
                  <option value="__none">dub (examples only)</option>
                )}
                <option value="__add">Add a repository…</option>
              </select>
            </div>
            <div className="composer__field composer__field--grow">
              <label className="composer__label" htmlFor="what-fails">
                What fails?
              </label>
              <input
                id="what-fails"
                className="composer__input"
                value={question}
                placeholder="The database times out while old links are being deleted"
                onChange={(event) => setQuestion(event.target.value)}
                disabled={busy}
              />
            </div>
            <button
              type="submit"
              className="action composer__go"
              disabled={!caps?.live || !traceRepo || question.trim().length < 4 || busy}
            >
              {job?.kind === "trace" && busy ? "Tracing" : "Trace"}
            </button>
            <p className="composer__note" aria-live="polite">
              {busy && job ? (
                <>
                  <span className="composer__pulse" aria-hidden="true" />
                  {job.kind === "map"
                    ? `Savant is reading all of ${job.repo} to map it. This takes a few minutes and happens once.`
                    : `Savant is reading all of ${job.repo} to follow this failure. This takes a few minutes.`}
                  {job.line ? <small>{job.line}</small> : null}
                </>
              ) : traceError ? (
                traceError
              ) : !caps ? (
                "Live tracing runs from the ChaosMap dev server. Open a saved example below."
              ) : !caps.live ? (
                "Add SUBQ_API_KEY to .env to trace your own failures. Until then, open a saved example below."
              ) : caps.repos.length === 0 ? (
                "Add a repository to trace failures in it, or open a saved example below."
              ) : (
                "Describe any failure in plain words. Savant reads the whole repository and follows it."
              )}
            </p>
          </form>

          <div className="result-head">
            <div className="intro__text">
              <div className="project">
                <span className="project__repo">
                  {graph.repo.name} <span>/</span> {graph.repo.commitSha.slice(0, 7)}
                </span>
                <label className="example">
                  <span className="example__label">Saved example</span>
                  <select
                    className="example__select"
                    value={origin === "replay" ? scenarioId : "__live"}
                    onChange={(event) => chooseScenario(event.target.value)}
                  >
                    {origin === "live" ? (
                      <option value="__live" disabled>
                        Choose one
                      </option>
                    ) : null}
                    {REPLAY_SCENARIOS.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.title}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <h1 className="intro__title">
                {origin === "replay" ? scenario.title : fault === "duplicate-webhook" ? "Duplicate webhook" : "Your trace"}
              </h1>
              <p className="intro__line" aria-live="polite">
                {activeHop
                  ? stepConsequence(activeHop, consequences)
                  : origin === "replay"
                    ? scenario.question
                    : fault === "duplicate-webhook" ? "What happens if the same event arrives twice?" : fault}
              </p>
            </div>
            <div className="controls" role="group" aria-label="Playback">
              <button type="button" className="action" onClick={playing ? () => setPlaying(false) : trace}>
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                >
                  <path d={playing ? "M7 5h3v14H7zM14 5h3v14h-3z" : "M8 5v14l11-7z"} />
                </svg>
                {actionLabel}
              </button>
              <div className="stepper">
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => stepBy(-1)}
                  disabled={activeStep <= 1}
                  aria-label="Previous step"
                >
                  ‹
                </button>
                <span className="step-meter" aria-live="polite">
                  {activeStep === 0 ? `${maxStep} steps` : `Step ${activeStep} of ${maxStep}`}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => stepBy(1)}
                  disabled={activeStep >= maxStep}
                  aria-label="Next step"
                >
                  ›
                </button>
              </div>
              {activeStep > 0 ? (
                <button type="button" className="quiet-btn" onClick={reset}>
                  Reset
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <div className={`stage ${mode === "architecture" ? "stage--architecture" : ""}`}>
          {mode === "path" ? (
            isPhone ? (
              <ol className="sequence" aria-label="Predicted impact steps">
                {hops.map((hop) => {
                  const reached = activeStep === 0 || hop.hop <= activeStep;
                  const now = activeStep === hop.hop;
                  return (
                    <li
                      key={hop.hop}
                      className={`sequence__item ${reached ? "sequence__item--lit" : ""}`}
                    >
                      <button
                        type="button"
                        data-tone={(hop.hop - 1) % 7}
                        className={`sequence__row ${reached ? "sequence__row--reached" : ""} ${
                          selectedStep === hop.hop ? "sequence__row--selected" : ""
                        } ${now ? "sequence__row--now" : ""}`}
                        onClick={() => selectStep(hop.hop)}
                        aria-label={`Step ${hop.hop}. ${stepConsequence(
                          hop,
                          consequences,
                        )}. ${SEVERITY_WORD[hop.severity]}.`}
                      >
                        <span
                          className={`sequence__dot sequence__dot--${hop.severity}`}
                          aria-hidden="true"
                        >
                          {hop.hop}
                        </span>
                        <span className="sequence__consequence">
                          {hop.predecessors?.length && (hop.predecessors.length > 1 || hop.predecessors[0] !== hop.hop - 1)
                            ? <small>After step {hop.predecessors.join(", ")} · </small> : null}
                          {stepConsequence(hop, consequences)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <div className="canvas">
                <PathStage
                  hops={hops}
                  graph={graph}
                  activeStep={activeStep}
                  selectedStep={selectedStep}
                  playing={playing}
                  consequences={consequences}
                  onSelect={selectStep}
                />
              </div>
            )
          ) : (
            <div className="canvas">
              <ArchitectureBoard
                graph={graph}
                hops={hops}
                activeStep={activeStep}
                onSelect={selectStep}
              />
            </div>
          )}
        </div>

        <div className="stage-foot">
          <button
            type="button"
            className="quiet-btn"
            onClick={() => {
              setPlaying(false);
              setSelectedStep(null);
              setMode(mode === "path" ? "architecture" : "path");
            }}
          >
            {mode === "path" ? "Show full architecture" : "Back to impact path"}
          </button>
          <div className="provenance">
            <span>Predicted path</span>
            {origin === "replay" ? (
              <span>
                Savant read {millions(REPLAY_MAP_TOKENS)} tokens to map Dub and {millions(scenario.simulateTokens)} to trace this
              </span>
            ) : null}
          </div>
        </div>
      </main>

      {selectedHop ? (
        <EvidencePanel
          hop={selectedHop}
          node={selectedNode}
          code={evidenceCode}
          testCode={testCode}
          consequenceText={stepConsequence(selectedHop, consequences)}
          evidenceState={stepStates.get(selectedHop.hop)}
          onClose={() => setSelectedStep(null)}
        />
      ) : null}

      {addOpen ? (
        <AddRepo
          live={caps?.live === true}
          onClose={() => setAddOpen(false)}
          onStarted={(id, repo) => {
            setAddOpen(false);
            setTraceError(null);
            setJob({ id, kind: "map", repo, status: "running", line: "" });
          }}
        />
      ) : null}

      {compareOpen ? <ComparePanel source={`${origin === "live" ? "Local run" : "Saved replay"} · ${graph.repo.name} @ ${graph.repo.commitSha.slice(0, 7)}`} bench={bench} onClose={() => setCompareOpen(false)} /> : null}
    </div>
  );
}

function severityColor(severity: Severity | undefined): string {
  switch (severity) {
    case "HARD_CRASH":
      return "#dd7265";
    case "SILENT_CORRUPTION":
      return "#e3aa5f";
    case "GRACEFUL_DEGRADE":
      return "#86dcc8";
    default:
      return "#2a3431";
  }
}
