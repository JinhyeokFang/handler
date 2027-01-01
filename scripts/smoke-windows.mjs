import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { powershell, windowsRun } from "./windows-env.mjs";

const { out, home, config, handler, answer, read, until, step, shot, finish } = windowsRun("smoke");
const korean = join(home, "한글 폴더", "내 작업 1");
mkdirSync(korean, { recursive: true });

function pipeDacl(path) {
  const script = `$p = New-Object System.IO.Pipes.NamedPipeClientStream('.', $env:HANDLER_TEST_PIPE, [System.IO.Pipes.PipeDirection]::InOut); $p.Connect(5000); $p.GetAccessControl().GetSecurityDescriptorSddlForm('Access'); $p.Dispose()`;
  return powershell(script, { HANDLER_TEST_PIPE: resolve(path) });
}

let pane = "";
await step("the daemon starts", async () => {
  console.log(handler("server", "start"));
  assert.match(handler("status", "server"), /status: running/);
});
await step("only the owner and SYSTEM can open the pipe", () => {
  const sddl = pipeDacl(join(config, "handler.sock"));
  console.log(sddl);
  assert.doesNotMatch(sddl, /;;;(WD|AN|BU|AU)\)/);
  assert.match(sddl, /^D:P\(/);
});
await step("S1 a workspace and pane are made and run a PowerShell command", async () => {
  const made = answer("workspace", "create", "--cwd", home, "--label", "windows");
  pane = made.root_pane?.pane_id ?? made.pane?.pane_id ?? answer("pane", "list").panes[0].pane_id;
  handler("pane", "run", pane, "Write-Output ('PS-' + $PSVersionTable.PSVersion.Major + '-' + (40+2))");
  const text = await until("PowerShell result", () => /PS-\d+-42/.test(read(pane)) && read(pane));
  writeFileSync(join(out, "s1-pane.txt"), text);
  shot("s1", "S1 PowerShell", pane);
  const { panes } = answer("pane", "list");
  writeFileSync(join(out, "s1-panes.json"), JSON.stringify(panes, null, 2));
});
await step("the program and working folder of a pane are known", async () => {
  handler("pane", "run", pane, "ping -n 20 127.0.0.1");
  const info = await until("ping", () => {
    const text = handler("pane", "process-info", "--pane", pane);
    return /ping/i.test(text) && text;
  });
  console.log(info);
  handler("pane", "send-keys", pane, "ctrl+c");
  await until("prompt after Ctrl+C", () => /Control-C\s+PS [^\n]*>\s*$/.test(read(pane)));
});
await step("S2 a command continues while the CLI disconnects and reconnects", async () => {
  handler("pane", "run", pane, "foreach ($n in 1..12) { Write-Output ('tick-' + $n); Start-Sleep -Milliseconds 700 }");
  await until("first text", () => /tick-2\b/.test(read(pane)));
  const before = JSON.parse(readFileSync(join(config, "holder.pid"), "utf8"));
  await until("last text", () => /tick-12\b/.test(read(pane)));
  assert.equal(JSON.parse(readFileSync(join(config, "holder.pid"), "utf8")), before);
  writeFileSync(join(out, "s2-pane.txt"), read(pane));
  shot("s2", "S2 CLI reconnect", pane);
});
await step("a command in a pane continues after the daemon changes", async () => {
  handler("pane", "run", pane, "foreach ($n in 1..15) { Write-Output ('hand-' + $n); Start-Sleep -Milliseconds 700 }");
  await until("first text", () => /hand-2\b/.test(read(pane)));
  const before = readFileSync(join(config, "daemon.pid"), "utf8").trim();
  handler("server", "live-handoff");
  await until("new daemon", () => readFileSync(join(config, "daemon.pid"), "utf8").trim() !== before);
  const text = await until("last text", () => /hand-15\b/.test(read(pane)) && read(pane));
  writeFileSync(join(out, "s2-handoff.ansi"), handler("pane", "read", pane, "--source", "recent", "--lines", "200", "--format", "ansi"));
  for (let at = 1; at <= 15; at += 1) assert.match(text, new RegExp(`hand-${at}\\b`));
  writeFileSync(join(out, "s2-handoff.txt"), text);
  shot("s2-handoff", "S2 daemon replaced", pane);
});
await step("S3 a pane opens in a folder with Hangul and spaces", async () => {
  const split = answer("pane", "split", pane, "--direction", "right", "--cwd", korean);
  const made = split.pane.pane_id;
  handler("pane", "run", made, "Write-Output ('AT[' + (Get-Location).Path + ']'); Set-Content -Path '메모 파일.txt' -Value 'ok'; (Get-ChildItem).Name");
  const text = await until("folder name", () => /AT\[.*한글 폴더.*내 작업 1\]/s.test(read(made)) && /메모 파일\.txt/.test(read(made)) && read(made));
  assert.ok(existsSync(join(korean, "메모 파일.txt")));
  writeFileSync(join(out, "s3-pane.txt"), text);
  shot("s3", "S3 Korean folder", made);
  handler("pane", "run", made, "Set-Location ..");
  await until("changed folder", () => {
    const { cwd } = answer("pane", "get", made).pane;
    return cwd.endsWith("한글 폴더");
  });
  handler("pane", "close", made);
});
await step("closing a pane ends its programs", async () => {
  const made = answer("pane", "split", pane, "--direction", "down").pane.pane_id;
  handler("pane", "run", made, "$PID; ping -n 600 127.0.0.2");
  await until("ping", () => /127\.0\.0\.2/.test(read(made)) && /Reply|응답|time/.test(read(made)));
  const count = () => powershell("@(Get-CimInstance Win32_Process -Filter \"Name='PING.EXE'\" | ? CommandLine -match '127.0.0.2').Count");
  assert.equal(count(), "1");
  handler("pane", "close", made);
  await until("ping ended", () => count() === "0");
});
await step("the daemon is stopped", async () => {
  handler("server", "stop");
  await until("file deleted", () => !existsSync(join(config, "handler.sock")));
});
finish();
