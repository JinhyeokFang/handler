import { createRequire } from "node:module";

type Pointer = bigint | number;
type Native = (...args: unknown[]) => number;

interface Library {
  func(name: string, result: unknown, args: unknown[]): Native;
}

interface Koffi {
  load(path: string | null): Library;
  out(type: unknown): unknown;
  pointer(type: unknown): unknown;
  address(value: unknown): bigint;
  proto(definition: string): unknown;
  register(callback: (...args: never[]) => void, type: unknown): bigint;
  unregister(callback: bigint): void;
  call(pointer: unknown, type: unknown, ...args: unknown[]): number;
  decode(pointer: unknown, offset: number, type: string): bigint | number;
  encode(pointer: unknown, offset: number, type: string, value: unknown): void;
}

function define() {
  const koffi = createRequire(import.meta.url)("koffi") as Koffi;
  const kernel32 = koffi.load("kernel32.dll");
  const advapi32 = koffi.load("advapi32.dll");
  const ntdll = koffi.load("ntdll.dll");
  const iphlpapi = koffi.load("iphlpapi.dll");
  const shell32 = koffi.load("shell32.dll");
  const ole32 = koffi.load("ole32.dll");
  const host = koffi.load(null);
  const HANDLE = "intptr_t";
  const DWORD = "uint32_t";
  const BOOL = "int";
  const TEXT = "const char16_t *";
  const MEMORY = "void *";
  const ADDRESS = "uintptr_t";
  const outNumber = koffi.out(koffi.pointer(DWORD));
  const outAddress = koffi.out(koffi.pointer(ADDRESS));
  const WaitCallback = koffi.proto("void HandlerWaitCallback(uintptr_t context, uint8_t timedOut)");
  const sinkShapes: Record<string, unknown> = {
    any: koffi.proto("int32_t HandlerSinkAny(uintptr_t self)"),
    query: koffi.proto("int32_t HandlerSinkQuery(uintptr_t self, uintptr_t wanted, uintptr_t out)"),
    preDelete: koffi.proto("int32_t HandlerSinkPreDelete(uintptr_t self, uint32_t flags, uintptr_t item)"),
    postDelete: koffi.proto("int32_t HandlerSinkPostDelete(uintptr_t self, uint32_t flags, uintptr_t item, int32_t result, uintptr_t made)"),
  };
  const callShapes = {
    none: koffi.proto("int32_t HandlerComNone(uintptr_t self)"),
    flags: koffi.proto("int32_t HandlerComFlags(uintptr_t self, uint32_t flags)"),
    delete: koffi.proto("int32_t HandlerComDelete(uintptr_t self, uintptr_t item, uintptr_t sink)"),
  };
  return {
    onCom: (shape: string, callback: (...given: (number | bigint)[]) => number) => koffi.register(callback as unknown as (...args: never[]) => void, koffi.pointer(sinkShapes[shape])),
    callCom: (self: Pointer, slot: number, shape: keyof typeof callShapes, ...args: Pointer[]) => {
      const table = BigInt(koffi.decode(BigInt(self), 0, ADDRESS));
      const target = BigInt(koffi.decode(table, slot * 8, ADDRESS));
      return koffi.call(target, callShapes[shape], self, ...args);
    },
    writeAddress: (at: Pointer, value: bigint) => koffi.encode(BigInt(at), 0, ADDRESS, value),
    startCom: ole32.func("CoInitializeEx", "int32_t", [ADDRESS, DWORD]),
    endCom: ole32.func("CoUninitialize", "void", []),
    createCom: ole32.func("CoCreateInstance", "int32_t", [MEMORY, ADDRESS, DWORD, MEMORY, outAddress]),
    shellItem: shell32.func("SHCreateItemFromParsingName", "int32_t", [TEXT, ADDRESS, MEMORY, outAddress]),
    onWait: (callback: (context: Pointer) => void) => koffi.register(callback as (...args: never[]) => void, koffi.pointer(WaitCallback)),
    offWait: (callback: bigint) => koffi.unregister(callback),
    addressOf: (memory: Buffer) => koffi.address(memory),
    lastError: kernel32.func("GetLastError", DWORD, []),
    closeHandle: kernel32.func("CloseHandle", BOOL, [HANDLE]),
    localFree: kernel32.func("LocalFree", ADDRESS, [ADDRESS]),
    currentProcess: kernel32.func("GetCurrentProcess", HANDLE, []),
    sessionOf: kernel32.func("ProcessIdToSessionId", BOOL, [DWORD, outNumber]),
    openProcess: kernel32.func("OpenProcess", HANDLE, [DWORD, BOOL, DWORD]),
    processTimes: kernel32.func("GetProcessTimes", BOOL, [HANDLE, MEMORY, MEMORY, MEMORY, MEMORY]),
    readMemory: kernel32.func("ReadProcessMemory", BOOL, [HANDLE, ADDRESS, MEMORY, ADDRESS, MEMORY]),
    snapshot: kernel32.func("CreateToolhelp32Snapshot", HANDLE, [DWORD, DWORD]),
    firstProcess: kernel32.func("Process32FirstW", BOOL, [HANDLE, MEMORY]),
    nextProcess: kernel32.func("Process32NextW", BOOL, [HANDLE, MEMORY]),
    createEvent: kernel32.func("CreateEventW", HANDLE, [ADDRESS, BOOL, BOOL, TEXT]),
    createPipe: kernel32.func("CreateNamedPipeW", HANDLE, [TEXT, DWORD, DWORD, DWORD, DWORD, DWORD, DWORD, MEMORY]),
    connectPipe: kernel32.func("ConnectNamedPipe", BOOL, [HANDLE, MEMORY]),
    pipeClient: kernel32.func("GetNamedPipeClientProcessId", BOOL, [HANDLE, outNumber]),
    waitFor: kernel32.func("RegisterWaitForSingleObject", BOOL, [outAddress, HANDLE, koffi.pointer(WaitCallback), ADDRESS, DWORD, DWORD]),
    stopWait: kernel32.func("UnregisterWaitEx", BOOL, [HANDLE, HANDLE]),
    cancel: kernel32.func("CancelIoEx", BOOL, [HANDLE, MEMORY]),
    finished: kernel32.func("GetOverlappedResult", BOOL, [HANDLE, MEMORY, outNumber, BOOL]),
    keepAwake: kernel32.func("SetThreadExecutionState", DWORD, [DWORD]),
    openToken: advapi32.func("OpenProcessToken", BOOL, [HANDLE, DWORD, outAddress]),
    tokenInformation: advapi32.func("GetTokenInformation", BOOL, [HANDLE, "int", MEMORY, DWORD, outNumber]),
    sidText: advapi32.func("ConvertSidToStringSidW", BOOL, [ADDRESS, koffi.out(koffi.pointer("char16_t *"))]),
    securityFromText: advapi32.func("ConvertStringSecurityDescriptorToSecurityDescriptorW", BOOL, [TEXT, DWORD, outAddress, outNumber]),
    queryProcess: ntdll.func("NtQueryInformationProcess", "int32_t", [HANDLE, "int", MEMORY, DWORD, outNumber]),
    tcpTable: iphlpapi.func("GetExtendedTcpTable", DWORD, [MEMORY, koffi.pointer(DWORD), BOOL, DWORD, "int", DWORD]),
    openDescriptor: host.func("uv_open_osfhandle", "int", [HANDLE]),
  };
}

let loaded: ReturnType<typeof define> | null = null;

export function native(): ReturnType<typeof define> {
  return (loaded ??= define());
}
