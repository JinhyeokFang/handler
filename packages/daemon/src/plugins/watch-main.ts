import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Session, type Debugger, type InspectorNotification } from "node:inspector";
import { parentPort, workerData } from "node:worker_threads";

export interface WatchedCode {
  id: string;
  folder: string;
  revision: string;
}

export interface WatchData {
  beat: Int32Array;
  code: WatchedCode[];
  stoppedPath: string;
}

const TICK_MS = 1_000;
const STILL_TICKS = 10;

const { beat, stoppedPath, ...given } = workerData as WatchData;
let code = given.code;
let last = -1;
let still = 0;

parentPort!.on("message", (next: WatchedCode[]) => (code = next));

function stop({ id, revision }: WatchedCode): void {
  const stopped = existsSync(stoppedPath) ? (JSON.parse(readFileSync(stoppedPath, "utf8")) as Record<string, string>) : {};
  writeFileSync(stoppedPath, `${JSON.stringify({ ...stopped, [id]: revision }, null, 2)}\n`, { mode: 0o600 });
  console.error(`daemon code of plugin ${id} did not return for ${STILL_TICKS}s; ending the daemon`);
  process.kill(process.pid, "SIGKILL");
}

function look(): void {
  const session = new Session();
  session.connectToMainThread();
  const urls = new Map<string, string>();
  session.on("Debugger.scriptParsed", ({ params }: InspectorNotification<Debugger.ScriptParsedEventDataType>) => urls.set(params.scriptId, params.url));
  session.on("Debugger.paused", ({ params }: InspectorNotification<Debugger.PausedEventDataType>) => {
    const owner = params.callFrames.flatMap(({ location }) => code.filter(({ folder }) => urls.get(location.scriptId)?.startsWith(folder)))[0];
    session.post("Debugger.resume", () => session.disconnect());
    if (owner) stop(owner);
  });
  session.post("Debugger.enable", () => session.post("Debugger.pause"));
}

setInterval(() => {
  const now = Atomics.load(beat, 0);
  still = now === last ? still + 1 : 0;
  last = now;
  if (still === STILL_TICKS && code.length > 0) look();
}, TICK_MS);
