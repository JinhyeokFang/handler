import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";
import { readSharedMemory, stopSharedMemory } from "./shared-memory.js";

const MAKE = `import _posixshmem, mmap, os, sys
name, size = sys.argv[1], int(sys.argv[2])
file = _posixshmem.shm_open(name, os.O_CREAT | os.O_RDWR, 0o600)
os.ftruncate(file, size)
memory = mmap.mmap(file, size)
memory[:size] = bytes(at % 251 for at in range(size))
`;

const python = (() => {
  try {
    execFileSync("python3", ["-I", "-c", "import _posixshmem"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

after(stopSharedMemory);

test("pixels left in shared memory are read once and the memory is given back", { skip: !python || (process.platform === "darwin" && !process.env.TEST_SHARED_MEMORY) }, () => {
  const name = `/handler-t${process.pid}`;
  const size = 3 * 1024 * 1024;
  const expected = Buffer.from(Array.from({ length: size }, (_, at) => at % 251));
  for (const [offset, asked, from, to] of [[0, 0, 0, size], [10, 20, 10, 30], [size - 5, 100, size - 5, size]] as const) {
    execFileSync("python3", ["-I", "-c", MAKE, name, String(size)]);
    const read = readSharedMemory(name, offset, asked, size);
    assert.equal(read?.equals(expected.subarray(from, to)), true, `${offset} ${asked} ${read?.length}`);
    assert.equal(readSharedMemory(name, 0, 0, size), null);
  }
  execFileSync("python3", ["-I", "-c", MAKE, name, "4096"]);
  assert.equal(readSharedMemory(name, 0, 0, 100), null);
});

test("a name that is not one shared memory is refused", () => {
  for (const name of ["", "/", "/a/b", "../../etc/passwd", "/..", "a\nb", "a\0b", `/${"x".repeat(300)}`]) assert.equal(readSharedMemory(name, 0, 0, 100), null);
});
