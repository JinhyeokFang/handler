import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { belongsToService, serviceEnvironment } from "./server-service.js";

const folder = mkdtempSync(join(tmpdir(), "handler-unit-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const [plain, moved] = [join(folder, "plain.service"), join(folder, "moved.service")];
writeFileSync(plain, `[Service]\n${serviceEnvironment("HANDLER_SERVICE", "1")}\n`);
writeFileSync(moved, `[Service]\n${serviceEnvironment("HANDLER_SERVICE", "1")}\n${serviceEnvironment("HANDLER_CONFIG_DIR", "/data/50%")}\n`);

test("only an installed Linux service starts the daemon, and never from inside the service itself", () => {
  assert.equal(belongsToService({}, "linux", plain), true);
  assert.equal(belongsToService({}, "linux", join(folder, "missing.service")), false);
  assert.equal(belongsToService({ HANDLER_SERVICE: "1" }, "linux", plain), false);
  assert.equal(belongsToService({}, "darwin", plain), false);
});

test("the service starts only the daemon of the settings folder it was installed with", () => {
  assert.equal(belongsToService({ HANDLER_CONFIG_DIR: "/elsewhere" }, "linux", plain), false);
  assert.equal(belongsToService({ HANDLER_CONFIG_DIR: "/data/50%" }, "linux", moved), true);
  assert.equal(belongsToService({}, "linux", moved), false);
});
