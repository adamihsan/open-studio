// Owner: agent S (generation studio). Generation jobs; logic lives in
// features/studio/generation.server.ts. Every handler is idempotent (row status + lease).
import {
  GEN_IMAGE_JOB,
  GEN_SWEEP_JOB,
  GEN_VIDEO_JOB,
  GEN_VIDEO_POLL_JOB,
  MAX_ATTEMPTS,
  pollVideoGeneration,
  runImageGeneration,
  runVideoGeneration,
  sweepStuckGenerations,
} from "@/features/studio/generation.server"
import { defineJob, type AnyJobDefinition } from "./define"

interface GenerationPayload {
  generationId: string
}

interface PollPayload {
  generationId: string
  n: number
}

export const jobs: Array<AnyJobDefinition> = [
  defineJob<GenerationPayload>({
    name: GEN_IMAGE_JOB,
    queue: {
      retryLimit: MAX_ATTEMPTS - 1,
      retryDelay: 5,
      retryBackoff: true,
      expireInSeconds: 600,
    },
    work: { localConcurrency: 3 },
    handler: (job, ctx) => runImageGeneration(job.data.generationId, ctx),
  }),
  defineJob<GenerationPayload>({
    name: GEN_VIDEO_JOB,
    queue: {
      retryLimit: MAX_ATTEMPTS - 1,
      retryDelay: 10,
      retryBackoff: true,
      expireInSeconds: 600,
    },
    work: { localConcurrency: 2 },
    handler: (job, ctx) => runVideoGeneration(job.data.generationId, ctx),
  }),
  defineJob<PollPayload>({
    name: GEN_VIDEO_POLL_JOB,
    // A poll never blocks: pending -> it enqueues the next poll with startAfter.
    queue: { retryLimit: 3, retryDelay: 10, expireInSeconds: 300 },
    work: { localConcurrency: 4, pollingIntervalSeconds: 2 },
    handler: (job, ctx) =>
      pollVideoGeneration(job.data.generationId, job.data.n, ctx),
  }),
  defineJob<object>({
    name: GEN_SWEEP_JOB,
    queue: { retryLimit: 0, expireInSeconds: 120 },
    schedule: { cron: "*/2 * * * *" },
    handler: (_job, ctx) => sweepStuckGenerations(ctx),
  }),
]
