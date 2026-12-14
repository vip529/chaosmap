import { readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import type { CascadeHop, ChaosMap, StepEvidence } from "./schemas";

export interface EvidenceOptions {
  citationsVerified: boolean;
  verifiedTestHops?: number[];
}

export type MapEdgeState = "forward" | "reverse-only" | "none";
export type ImportLinkState = "forward" | "reverse" | "none" | "unreadable";

export interface TransitionEvidence {
  hop: number;
  from: string;
  to: string;
  mapEdge: MapEdgeState;
  importLink: ImportLinkState;
  reasons: string[];
}

const EXTENSIONS = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mts",
  ".mjs",
  "/index.ts",
  "/index.tsx",
  "/index.js",
];

function importSpecifiers(content: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /from\s+["']([^"']+)["']/g,
    /import\s+["']([^"']+)["']/g,
    /import\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers;
}

function resolveCandidates(specifier: string, fromFile: string): string[] {
  let base: string;
  if (specifier.startsWith(".")) {
    base = join(dirname(fromFile), specifier);
  } else if (specifier.startsWith("@/")) {
    const appRoot = fromFile.startsWith("apps/web/") ? "apps/web" : "";
    base = join(appRoot, specifier.slice(2));
  } else {
    return [];
  }
  const normalized = normalize(base).replace(/\\/g, "/");
  return EXTENSIONS.map((extension) => `${normalized}${extension}`);
}

async function fileContent(root: string, file: string): Promise<string | null> {
  try {
    return await readFile(join(root, file), "utf8");
  } catch {
    return null;
  }
}

async function importsFile(root: string, fromFile: string, toFile: string): Promise<boolean> {
  const content = await fileContent(root, fromFile);
  if (content === null) return false;
  const target = normalize(toFile).replace(/\\/g, "/");
  return importSpecifiers(content).some((specifier) =>
    resolveCandidates(specifier, fromFile).includes(target),
  );
}

export async function assessTransitions(
  root: string,
  chaosmap: ChaosMap,
  hops: CascadeHop[],
): Promise<TransitionEvidence[]> {
  const edges = new Set(chaosmap.edges.map((edge) => `${edge.from}->${edge.to}`));
  const transitions: TransitionEvidence[] = [];

  for (let index = 1; index < hops.length; index += 1) {
    const previous = hops[index - 1];
    const current = hops[index];
    if (!previous || !current) continue;

    const forwardEdge = edges.has(`${previous.nodeId}->${current.nodeId}`);
    const reverseEdge = edges.has(`${current.nodeId}->${previous.nodeId}`);
    const mapEdge: MapEdgeState = forwardEdge ? "forward" : reverseEdge ? "reverse-only" : "none";

    let importLink: ImportLinkState;
    const previousSource = await fileContent(root, previous.ref.file);
    const currentSource = await fileContent(root, current.ref.file);
    if (previousSource === null || currentSource === null) {
      importLink = "unreadable";
    } else if (await importsFile(root, previous.ref.file, current.ref.file)) {
      importLink = "forward";
    } else if (await importsFile(root, current.ref.file, previous.ref.file)) {
      importLink = "reverse";
    } else {
      importLink = "none";
    }

    const reasons: string[] = [];
    reasons.push(
      mapEdge === "forward"
        ? "the architecture map has a directed edge from the previous step"
        : mapEdge === "reverse-only"
          ? "the architecture map has only the reverse edge; direction is unconfirmed, not contradicted"
          : "no directed edge in the architecture map; this is unknown, not a contradiction",
    );
    reasons.push(
      importLink === "forward"
        ? "the previous step's file imports the current step's file"
        : importLink === "reverse"
          ? "the current step's file imports the previous step's file; direction is unconfirmed"
          : importLink === "none"
            ? "no direct import between the two cited files"
            : "one of the cited files could not be read",
    );

    transitions.push({
      hop: current.hop,
      from: previous.nodeId,
      to: current.nodeId,
      mapEdge,
      importLink,
      reasons,
    });
  }

  return transitions;
}

export async function evidenceForHops(
  root: string,
  chaosmap: ChaosMap,
  hops: CascadeHop[],
  options: EvidenceOptions,
): Promise<StepEvidence[]> {
  const transitions = await assessTransitions(root, chaosmap, hops);
  const byHop = new Map(transitions.map((transition) => [transition.hop, transition]));

  return hops.map((hop, index) => {
    const reasons: string[] = [];
    if (options.citationsVerified) {
      reasons.push("cited file and line range checked against the checkout");
    }
    if (index === 0) {
      reasons.push("entry step has no upstream transition to validate");
      return { hop: hop.hop, state: "predicted", reasons };
    }

    const transition = byHop.get(hop.hop);
    reasons.push(...(transition?.reasons ?? ["no transition evidence was computed"]));
    if (options.verifiedTestHops?.includes(hop.hop)) {
      return {
        hop: hop.hop,
        state: "experimentally_verified",
        reasons: [...reasons, "regression test reproduced the expected failure"],
      };
    }
    if (options.citationsVerified && transition?.importLink === "forward") {
      return { hop: hop.hop, state: "source_supported", reasons };
    }
    return { hop: hop.hop, state: "predicted", reasons };
  });
}
