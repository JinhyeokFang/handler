import { err, printMethodResponse } from "./common.js";

const USAGE =
  "usage: handler notification show <title> [--body TEXT] [--position top-left|top-right|bottom-left|bottom-right] [--sound none|done|request]";

export async function runNotificationCommand(args: string[]): Promise<number> {
  switch (args[0]) {
    case undefined:
      printNotificationHelp();
      return 2;
    case "show":
      return notificationShow(args.slice(1));
    case "help":
    case "--help":
    case "-h":
      printNotificationHelp();
      return 0;
    default:
      printNotificationHelp();
      return 2;
  }
}

async function notificationShow(args: string[]): Promise<number> {
  const title = args[0];
  if (title === undefined || ["help", "--help", "-h"].includes(title)) {
    err(USAGE);
    return 2;
  }
  let body: string | null = null;
  let position: string | null = null;
  let sound = "none";
  for (let i = 1; i < args.length; ) {
    const arg = args[i]!;
    const value = args[i + 1];
    if (arg === "--body" || arg === "--position" || arg === "--sound") {
      if (value === undefined) {
        err(`missing value for ${arg}`);
        return 2;
      }
      if (arg === "--body") body = value;
      else if (arg === "--position") {
        if (!["top-left", "top-right", "bottom-left", "bottom-right"].includes(value)) {
          err(`invalid position: ${value} (expected top-left, top-right, bottom-left, or bottom-right)`);
          return 2;
        }
        position = value;
      } else {
        if (!["none", "done", "request"].includes(value)) {
          err(`invalid sound: ${value} (expected none, done, or request)`);
          return 2;
        }
        sound = value;
      }
      i += 2;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  return printMethodResponse("cli:notification:show", "notification.show", { title, body, position, sound });
}

function printNotificationHelp(): void {
  err("handler notification commands:");
  err(`  ${USAGE.slice("usage: ".length)}`);
}
