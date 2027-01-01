import { automaticMark } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import type { AgentRunState } from "../../state.js";

export type InterruptionCause = "daemon" | "claude" | "holder";

function taskList(tasks: string[]): string {
  return tasks.map((task) => `「${task}」`).join(", ");
}

export function stoppedTasks(run: AgentRunState): string[] {
  return run.background ? run.background.filter((task) => !task.waits).map((task) => task.name) : run.tasks;
}

export function movedText(cwd: string, tasks: string[]): string {
  return tr("agent.moved_folder", { mark: automaticMark(), cwd, tasks: taskList(tasks) });
}

export function interruptionText(run: AgentRunState, continues: boolean, cause: InterruptionCause = "daemon"): string | null {
  if (cause === "daemon" && (continues || run.queued.length === 0)) return null;
  const tasks = stoppedTasks(run);
  let first = tr("agent.queued_not_sent");
  if (cause !== "daemon") {
    if (run.turn) first = [tr(`agent.work_cut_off_${cause}`), ...(tasks.length > 0 ? [tr("agent.tasks_also_stopped", { tasks: taskList(tasks) })] : [])].join(" ");
    else if (tasks.length > 0) first = tr(`agent.tasks_stopped_${cause}`, { tasks: taskList(tasks) });
    else first = tr(`agent.queued_not_sent_${cause}`);
  }
  const lines = [first];
  if (!continues) for (const { text, images } of run.queued) lines.push(`${tr("agent.unsent_message", { text })}${images.length > 0 ? ` (${tr("agent.image_count", { count: images.length })})` : ""}`);
  return lines.join("\n");
}

export function continueText(run: AgentRunState, cause: InterruptionCause = "daemon"): string {
  const tasks = run.tasks.length > 0 ? tr("agent.stopped_tasks", { tasks: taskList(run.tasks) }) : "";
  if (!run.turn) return `${automaticMark()} ${tr(`agent.tasks_ended_${cause}`)} ${tasks}`;
  return [automaticMark(), tr(`agent.work_cut_off_${cause}`), tr("agent.check_then_continue"), ...(tasks ? [tasks] : [])].join(" ");
}
