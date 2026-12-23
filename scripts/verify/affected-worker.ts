import { parentPort, workerData } from "node:worker_threads";
import { z } from "zod";
import { analyzeEagerly } from "./affected-analyze.js";

const request = z.object({ root: z.string(), files: z.array(z.string()), topNames: z.array(z.string()) }).parse(workerData);
parentPort?.postMessage(analyzeEagerly(request));
