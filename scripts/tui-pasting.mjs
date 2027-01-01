import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { runTui } from "@handler/tui";

const READ_MS = 700;
const { code } = await runTui({
  clipboard: async () => {
    await sleep(READ_MS);
    return { extension: "png", media_type: "image/png", data: readFileSync(process.env.TEST_PASTED).toString("base64") };
  },
});
process.exit(code);
