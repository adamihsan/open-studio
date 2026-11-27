/**
 * Job registry (owner: foundation). Every feature already has its own file below:
 * add jobs there, do not edit this list.
 */
import type { AnyJobDefinition } from "./define"
import { jobs as systemJobs } from "./system"
import { jobs as generationJobs } from "./generation" // D
import { jobs as studioJobs } from "./studio" // S (budget settle + drops)
import { jobs as missionJobs } from "./missions" // E

export const allJobs: Array<AnyJobDefinition> = [
  ...systemJobs,
  ...generationJobs,
  ...studioJobs,
  ...missionJobs,
]
