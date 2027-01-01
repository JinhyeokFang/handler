export interface Program {
  file: string;
  args: string[];
  options: { windowsHide?: boolean; windowsVerbatimArguments?: boolean };
}

export interface Os {
  name: "macos" | "linux" | "windows";
  program(file: string, args?: string[], env?: NodeJS.ProcessEnv): Program;
  commandFile: string;
  commandLine(text: string, options?: { login?: boolean; env?: NodeJS.ProcessEnv }): Program;
  claudeCommand(text: string, env?: NodeJS.ProcessEnv): Program;
  commandArgv(text: string, options?: { login?: boolean }): string[];
  opener(url: string, env?: NodeJS.ProcessEnv): Program | null;
  findProgram(name: string, env?: NodeJS.ProcessEnv): string | null;
  socketAddress(path: string): string;
  socketInUse(path: string): string;
  treeAlive(pid: number): boolean;
  ssh: { sharesOneConnection: boolean; settings(env?: NodeJS.ProcessEnv): string[]; needs(name: string): boolean };
  stopTree(pid: number, signal?: "SIGTERM" | "SIGKILL"): boolean;
}
