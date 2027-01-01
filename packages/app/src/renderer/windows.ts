export interface WindowsState {
  lead: string;
  focused: boolean;
  open: string[];
  shown: string[];
}

export interface WindowPlace {
  workspaceId: string | null;
  tabId: string | null;
  screen: string | null;
}

const params = new URLSearchParams(globalThis.location?.search ?? "");

export const seat = params.get("window") ?? "main";

let state: WindowsState = { lead: params.get("lead") ?? seat, focused: true, open: params.get("open")?.split(",") ?? [seat], shown: [] };

export function setWindows(next: WindowsState): void {
  state = next;
}

export function leads(): boolean {
  return state.lead === seat;
}

export function appFocused(): boolean {
  return state.focused;
}

export function shownElsewhere(paneId: string): boolean {
  return state.shown.includes(paneId);
}

export function isOpenSeat(name: string): boolean {
  return state.open.includes(name);
}

export function seatKey(key: string): string {
  return seat === "main" ? key : `${key}@${seat}`;
}

export function seatOfKey(key: string): string {
  return key.split("@")[1] ?? "main";
}
