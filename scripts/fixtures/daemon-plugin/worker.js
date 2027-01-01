import { parentPort, workerData } from "node:worker_threads";

parentPort.postMessage(workerData.n + 1);
