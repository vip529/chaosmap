import { z } from "zod";

export const RefSchema = z
  .object({
    file: z.string().min(1),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    symbol: z.string().min(1).optional(),
  })
  .refine((ref) => ref.endLine >= ref.startLine, {
    message: "endLine must be greater than or equal to startLine",
  });

export const NodeTypeSchema = z.enum([
  "client",
  "api_route",
  "middleware",
  "auth_guard",
  "worker",
  "queue",
  "database",
  "table",
  "cache",
  "webhook",
  "external_service",
]);

export const EdgeKindSchema = z.enum([
  "http",
  "calls",
  "reads",
  "writes",
  "queries",
  "publishes",
  "consumes",
  "emits",
  "guards",
  "webhook_in",
  "webhook_out",
]);

export const GraphNodeSchema = z.object({
  id: z.string().min(1),
  type: NodeTypeSchema,
  name: z.string().min(1),
  ref: RefSchema,
});

export const GraphEdgeSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  kind: EdgeKindSchema,
  ref: RefSchema,
});

export const ChaosMapSchema = z.object({
  version: z.literal(1),
  repo: z.object({
    name: z.string().min(1),
    commitSha: z.string().min(1),
    root: z.string().min(1),
  }),
  generatedAt: z.string(),
  model: z.string().min(1),
  nodes: z.array(GraphNodeSchema).min(1),
  edges: z.array(GraphEdgeSchema),
});

export const SeveritySchema = z.enum(["HARD_CRASH", "SILENT_CORRUPTION", "GRACEFUL_DEGRADE"]);

export const CascadeEffectSchema = z.enum([
  "failure",
  "success",
  "retry",
  "recovery",
  "guard",
  "reset",
]);

export const CascadeHopSchema = z.object({
  hop: z.number().int().positive(),
  nodeId: z.string().min(1),
  severity: SeveritySchema,
  effect: CascadeEffectSchema.optional(),
  guardCondition: z.string().min(1).optional(),
  predecessors: z.array(z.number().int().positive()).optional(),
  branch: z.string().min(1).optional(),
  terminal: z.boolean().optional(),
  mechanism: z.string().min(1),
  ref: RefSchema,
});

// An observed dependency and a proposed failure transition have different semantics.
export const ProposedKindSchema = z.enum([...EdgeKindSchema.options, "invalidates", "retries", "propagates", "skips", "recovers"]);
export const ProposedEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  kind: ProposedKindSchema,
  condition: z.string().min(1).optional(),
  ref: RefSchema,
});

export const EvidenceStateSchema = z.enum([
  "predicted",
  "source_supported",
  "experimentally_verified",
]);

export const StepEvidenceSchema = z.object({
  hop: z.number().int().positive(),
  state: EvidenceStateSchema,
  reasons: z.array(z.string().min(1)),
});

export const SimulationResultSchema = z.object({
  version: z.literal(1),
  chaosmapCommit: z.string().min(1),
  trigger: z.object({
    kind: z.enum(["fault", "diff"]),
    input: z.string().min(1),
    startNode: z.string().min(1).optional(),
  }),
  hops: z.array(CascadeHopSchema).min(1),
  evidence: z.array(StepEvidenceSchema).optional(),
  proposedEdges: z.array(ProposedEdgeSchema).optional(),
  regressionTest: z
    .object({
      filename: z.string().min(1),
      framework: z.enum(["vitest", "jest"]),
      code: z.string().min(1),
      expectedFailure: z.string().min(1).optional(),
      targetRef: RefSchema,
    })
    .optional(),
});

export type Ref = z.infer<typeof RefSchema>;
export type NodeType = z.infer<typeof NodeTypeSchema>;
export type EdgeKind = z.infer<typeof EdgeKindSchema>;
export type GraphNode = z.infer<typeof GraphNodeSchema>;
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;
export type ChaosMap = z.infer<typeof ChaosMapSchema>;
export type Severity = z.infer<typeof SeveritySchema>;
export type CascadeEffect = z.infer<typeof CascadeEffectSchema>;
export type CascadeHop = z.infer<typeof CascadeHopSchema>;
export type ProposedEdge = z.infer<typeof ProposedEdgeSchema>;
export type EvidenceState = z.infer<typeof EvidenceStateSchema>;
export type StepEvidence = z.infer<typeof StepEvidenceSchema>;
export type SimulationResult = z.infer<typeof SimulationResultSchema>;
