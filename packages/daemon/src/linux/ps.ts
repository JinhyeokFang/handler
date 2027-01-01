import type { ProcessTable, ProcRow } from "../os.js";

type Column = (row: ProcRow, proc: ProcessTable, environment: boolean) => string | number;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const two = (value: number): string => String(value).padStart(2, "0");

export function elapsed(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor(seconds / 3_600) % 24;
  const clock = `${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
  if (days > 0) return `${days}-${two(hours)}:${clock}`;
  return hours > 0 ? `${two(hours)}:${clock}` : clock;
}

function startedAt(age: number): string {
  const at = new Date(Date.now() - age * 1_000);
  return `${DAYS[at.getDay()]} ${MONTHS[at.getMonth()]} ${String(at.getDate()).padStart(2)} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())} ${at.getFullYear()}`;
}

const command: Column = (row, proc, environment) => [proc.commandLine(row.pid) || `(${row.comm})`, ...(environment ? proc.environment(row.pid) : [])].join(" ").replaceAll("\n", "\\012");

const COLUMNS: Record<string, Column> = {
  pid: (row) => row.pid,
  ppid: (row) => row.ppid,
  pgid: (row) => row.pgid,
  tpgid: (row) => row.tpgid,
  stat: (row) => row.state,
  comm: (row) => row.comm,
  ucomm: (row) => row.comm,
  etime: (row) => elapsed(row.age),
  lstart: (row) => startedAt(row.age),
  args: command,
  command,
};

export function terminalNumber(name: string): number {
  const number = Number(/^pts\/(\d+)$/.exec(name)?.[1] ?? NaN);
  return (136 << 8) | (number & 0xff) | ((number & ~0xff) << 12);
}

export function ps(args: string[], proc: ProcessTable): string {
  let columns: Column[] = [];
  let environment = false;
  let rows = (): ProcRow[] => [...proc.rows().values()];
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]!;
    const value = () => args[(index += 1)]!;
    if (flag === "-o") columns = value().split(",").map((name) => COLUMNS[name.replace(/=$/, "")]!);
    else if (flag === "-E") environment = true;
    else if (flag === "-p") {
      const pids = value().split(",").map(Number);
      rows = () => pids.flatMap((pid) => proc.row(pid) ?? []);
    } else if (flag === "-g") {
      const group = Number(value());
      rows = () => [...proc.rows().values()].filter((row) => row.pgid === group);
    } else if (flag === "-t") {
      const terminal = terminalNumber(value());
      rows = () => [...proc.rows().values()].filter((row) => row.tty === terminal);
    }
  }
  return rows().map((row) => `${columns.map((column) => column(row, proc, environment)).join(" ")}\n`).join("");
}
