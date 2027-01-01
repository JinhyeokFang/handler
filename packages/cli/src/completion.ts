import { err, outRaw, readAsset } from "./common.js";

const SHELLS = ["bash", "elvish", "fish", "powershell", "zsh"];

export function runCompletionCommand(args: string[]): number {
  const shell = args[0];
  const usage = () => err(`usage: handler completion <${SHELLS.join("|")}>`);
  if (shell === undefined) {
    usage();
    return 2;
  }
  if (["help", "--help", "-h"].includes(shell)) {
    usage();
    return 0;
  }
  if (args.length !== 1) {
    usage();
    return 2;
  }
  if (!SHELLS.includes(shell)) {
    err(`unknown shell: ${shell}`);
    usage();
    return 2;
  }
  outRaw(readAsset(`completion-${shell}.txt`));
  return 0;
}
