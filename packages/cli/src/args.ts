import { err } from "./common.js";

export class ArgCursor {
  index = 0;

  constructor(readonly args: string[]) {}

  get done(): boolean {
    return this.index >= this.args.length;
  }

  peek(): string {
    return this.args[this.index]!;
  }

  value(flag: string): string | null {
    const value = this.args[this.index + 1];
    if (value === undefined) {
      err(`missing value for ${flag}`);
      return null;
    }
    this.index += 2;
    return value;
  }

  skip(count = 1): void {
    this.index += count;
  }
}

export function unknownOption(option: string): number {
  err(`unknown option: ${option}`);
  return 2;
}
