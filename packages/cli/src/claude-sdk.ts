import type { ClaudeSdkStatus } from "@handler/shared";
import { err, out, sendRequest } from "./common.js";

interface SdkModule {
  CLAUDE_SDK: { version: string; terms: string };
  claudeSdkDir(): string;
  installClaudeSdk(): Promise<void>;
  loadClaudeSdk(): Promise<void>;
  claudeSdkStatus(): ClaudeSdkStatus;
}

const USAGE = "usage: handler claude-sdk <status|install>";

async function running(method: string): Promise<{ status?: ClaudeSdkStatus; error?: string } | null> {
  const answer = await sendRequest("cli:claude-sdk", method, {}).catch(() => null);
  if (!answer) return null;
  const error = (answer as { error?: { code: string; message: string } }).error;
  if (error?.code === "server_not_running") return null;
  return error ? { error: error.message } : { status: (answer as { result: ClaudeSdkStatus }).result };
}

export async function runClaudeSdkCommand(args: string[]): Promise<number> {
  const [action, ...rest] = args;
  if (rest.length > 0 || (action !== "status" && action !== "install")) {
    err(USAGE);
    return 2;
  }
  const sdk = (await import("@handler/daemon/agent/claude-sdk")) as SdkModule;
  if (action === "install") {
    const answer = await running("claude_sdk.install");
    if (answer?.error) {
      err(answer.error);
      return 1;
    }
    try {
      if (!answer) await sdk.installClaudeSdk();
    } catch (error) {
      err((error as Error).message);
      return 1;
    }
    out(`Claude Agent SDK ${sdk.CLAUDE_SDK.version} is ready. Terms: ${sdk.CLAUDE_SDK.terms}`);
    return 0;
  }
  const answer = await running("claude_sdk.status");
  if (!answer) await sdk.loadClaudeSdk();
  const status = answer?.status ?? sdk.claudeSdkStatus();
  out(status.ready ? `ready (${status.version})` : `not installed; run: handler claude-sdk install`);
  return status.ready ? 0 : 1;
}
