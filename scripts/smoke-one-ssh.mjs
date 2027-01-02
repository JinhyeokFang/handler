import { oneSshSteps } from "./one-ssh.mjs";
import { testEnv } from "./test-env.mjs";

const env = await testEnv("smoke-one-ssh");
process.env.HANDLER_SSH_RELAY = "1";
let failed = 0;
for (const [title, run] of oneSshSteps({ dir: env.work("far"), sh: "/bin/sh", version: env.shared.HANDLER_VERSION })) {
  const began = Date.now();
  const error = await run(env.shared).then(() => null, (reason) => reason);
  if (error) failed += 1;
  console.log(`${error ? "✗" : "✓"} ${title} (${Date.now() - began}ms)${error ? `\n${error.stack}` : ""}`);
}
await env.stop();
process.exit(failed > 0 ? 1 : 0);
