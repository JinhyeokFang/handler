import childProcess from "node:child_process";
import { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const spawn = childProcess.spawn;
childProcess.spawn = (file, args, options) => {
  if (!/electron(\.exe)?$/i.test(file)) return spawn(file, args, options);
  writeFileSync(process.env.TEST_NOTED_WINDOW, JSON.stringify(Object.fromEntries(Object.entries(options.env).filter(([name]) => name.startsWith("HANDLER_")))));
  return spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
};
syncBuiltinESMExports();
