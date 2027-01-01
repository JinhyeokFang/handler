import { native } from "./native.js";

const CONTINUOUS = 0x8000_0000;
const SYSTEM_REQUIRED = 0x1;

export function keepWindowsAwake(on: boolean): void {
  if (native().keepAwake(on ? CONTINUOUS + SYSTEM_REQUIRED : CONTINUOUS) === 0) throw new Error("Windows refused to stay awake");
}
