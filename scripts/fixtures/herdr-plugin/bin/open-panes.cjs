#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const { renameSync, writeFileSync } = require("node:fs");
const { connect } = require("node:net");
const { join } = require("node:path");

const { HERDR_PANE_ID, HERDR_PLUGIN_STATE_DIR, HERDR_SOCKET_PATH } = process.env;
const herdr = (...args) => JSON.parse(execFileSync("herdr", args, { encoding: "utf8" })).result;
const socket = connect(HERDR_SOCKET_PATH);
let text = "";
socket.write(`${JSON.stringify({ id: "1", method: "pane.split", params: { target_pane_id: HERDR_PANE_ID, direction: "down" } })}\n`);
socket.on("data", (chunk) => (text += chunk));
socket.on("end", () => {
  const opened = {
    socket: JSON.parse(text).result.pane.pane_id,
    split: herdr("pane", "split", HERDR_PANE_ID, "--direction", "right", "--no-focus").pane.pane_id,
    tab: herdr("tab", "create", "--no-focus").root_pane.pane_id,
  };
  const path = join(HERDR_PLUGIN_STATE_DIR, "opened.json");
  writeFileSync(`${path}.new`, JSON.stringify(opened));
  renameSync(`${path}.new`, path);
});
