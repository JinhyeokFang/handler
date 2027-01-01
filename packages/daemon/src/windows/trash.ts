import { resolve } from "node:path";
import { native } from "./native.js";

const SINGLE_THREADED = 0x2;
const ALL_CONTEXTS = 0x17;
const FILE_OPERATION = "3ad05575-8857-4850-9277-11b85bdb8e09";
const I_FILE_OPERATION = "947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8";
const I_SHELL_ITEM = "43826d1e-e718-42ee-bc55-a1e261c37bfe";
const WITHOUT_WINDOWS = 0x4 | 0x10 | 0x200 | 0x400;
const ALLOW_UNDO = 0x40;
const RECYCLE_ON_DELETE = 0x0008_0000;
const EARLY_FAILURE = 0x0010_0000;
const WILL_BE_RECYCLED = 0x80;
const ABORT = 0x8000_4004 | 0;
const NO_INTERFACE = 0x8000_4002 | 0;
const SINK_METHODS = 19;
const QUERY_INTERFACE = 0;
const PRE_DELETE = 11;
const POST_DELETE = 12;
const SLOT = { release: 2, setFlags: 5, deleteItem: 18, perform: 21 };

export function guidBytes(text: string): Buffer {
  const hex = Buffer.from(text.replaceAll("-", ""), "hex");
  return Buffer.concat([hex.subarray(0, 4).reverse(), hex.subarray(4, 6).reverse(), hex.subarray(6, 8).reverse(), hex.subarray(8)]);
}

function check(step: string, result: number): void {
  if (result < 0) throw new Error(`${step}: Windows error 0x${(result >>> 0).toString(16)}`);
}

export async function moveToRecycleBin(path: string): Promise<void> {
  const api = native();
  const started = api.startCom(0, SINGLE_THREADED);
  const slots = new Map<string, bigint>();
  let recycled = false;
  let refused = false;
  const method = (shape: string, answer: (...given: (number | bigint)[]) => number) => {
    const pointer = api.onCom(shape, answer);
    slots.set(`${shape}${slots.size}`, pointer);
    return pointer;
  };
  const plain = Array.from({ length: SINK_METHODS }, (_, slot) => {
    if (slot === QUERY_INTERFACE) {
      return method("query", (_self, _wanted, out) => {
        api.writeAddress(out!, 0n);
        return NO_INTERFACE;
      });
    }
    if (slot === PRE_DELETE) {
      return method("preDelete", (_self, flags) => {
        if (Number(flags) & WILL_BE_RECYCLED) return 0;
        refused = true;
        return ABORT;
      });
    }
    if (slot === POST_DELETE) {
      return method("postDelete", (_self, _flags, _item, result, made) => {
        recycled = Number(result) >= 0 && BigInt(made ?? 0) !== 0n;
        return 0;
      });
    }
    return method("any", () => 0);
  });
  const table = Buffer.alloc(SINK_METHODS * 8);
  plain.forEach((pointer, slot) => table.writeBigUInt64LE(BigInt(pointer), slot * 8));
  const sink = Buffer.alloc(8);
  sink.writeBigUInt64LE(api.addressOf(table));
  const operation = [0n];
  const item = [0n];
  try {
    check("recycle bin", api.createCom(guidBytes(FILE_OPERATION), 0, ALL_CONTEXTS, guidBytes(I_FILE_OPERATION), operation));
    check(path, api.shellItem(resolve(path), 0, guidBytes(I_SHELL_ITEM), item));
    check("recycle bin", api.callCom(operation[0]!, SLOT.setFlags, "flags", WITHOUT_WINDOWS | ALLOW_UNDO | RECYCLE_ON_DELETE | EARLY_FAILURE));
    check(path, api.callCom(operation[0]!, SLOT.deleteItem, "delete", item[0]!, api.addressOf(sink)));
    const result = api.callCom(operation[0]!, SLOT.perform, "none");
    if (refused) throw new Error(`${path} cannot go to the Recycle Bin, so it was not deleted`);
    check(path, result);
    if (!recycled) throw new Error(`${path} was not moved to the Recycle Bin`);
  } finally {
    for (const [pointer] of [item, operation]) if (pointer) api.callCom(pointer, SLOT.release, "none");
    for (const pointer of slots.values()) api.offWait(pointer);
    if (started >= 0) api.endCom();
  }
}
