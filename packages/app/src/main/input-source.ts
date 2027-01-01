import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir, os } from "@handler/shared";

const SWIFT_SOURCE = `import Carbon
import Foundation

func sourceId(_ source: TISInputSource) -> String {
  guard let raw = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return "" }
  return Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String
}

let args = CommandLine.arguments
if args.count >= 2 && args[1] == "ascii" {
  let current = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
  let ascii = TISCopyCurrentASCIICapableKeyboardLayoutInputSource().takeRetainedValue()
  if sourceId(current) == sourceId(ascii) {
    print("")
  } else if TISSelectInputSource(ascii) == noErr {
    print(sourceId(current))
  } else {
    print("")
  }
} else if args.count >= 3 && args[1] == "select" {
  let filter = [kTISPropertyInputSourceID as String: args[2]] as CFDictionary
  if let list = TISCreateInputSourceList(filter, false)?.takeRetainedValue() as? [TISInputSource], let source = list.first {
    TISSelectInputSource(source)
  }
} else if args.count >= 2 && args[1] == "current" {
  print(sourceId(TISCopyCurrentKeyboardInputSource().takeRetainedValue()))
}
`;

let helperPath: Promise<string | null> | null = null;
let active = false;
let previous: string | null = null;
let chain: Promise<void> = Promise.resolve();

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 3000 }, (error, stdout) => resolve(error ? "" : stdout.trim()));
  });
}

export function inputSourceHelper(): Promise<string | null> {
  if (helperPath) return helperPath;
  helperPath = (async () => {
    if (os.name !== "macos") return null;
    const dir = join(configDir(), "bin");
    const binary = join(dir, "handler-input-source");
    if (existsSync(binary)) return binary;
    mkdirSync(dir, { recursive: true });
    const source = join(dir, "handler-input-source.swift");
    writeFileSync(source, SWIFT_SOURCE);
    await new Promise<void>((resolve) => execFile("/usr/bin/swiftc", ["-O", "-o", binary, source], { timeout: 120_000 }, () => resolve()));
    return existsSync(binary) ? binary : null;
  })();
  return helperPath;
}

export function setAsciiInputSource(wanted: boolean): void {
  chain = chain.then(async () => {
    if (wanted === active) return;
    const helper = await inputSourceHelper();
    if (!helper) return;
    if (wanted) {
      const prior = await run(helper, ["ascii"]);
      previous = prior || null;
      active = true;
    } else {
      if (previous) await run(helper, ["select", previous]);
      previous = null;
      active = false;
    }
  });
}
