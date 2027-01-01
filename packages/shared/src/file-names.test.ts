import { test } from "node:test";
import assert from "node:assert/strict";
import { fileName, matchFiles } from "./file-names.js";

test("names that start with the word come first, then names, then folders", () => {
  const files = ["cloud/a.ts", "src/my-cloud.ts", "src/cloud.ts", "날씨/표.csv".normalize("NFD"), "readme.md"].map(fileName);
  assert.deepEqual(matchFiles(files, ["Cloud"]), ["src/cloud.ts", "src/my-cloud.ts", "cloud/a.ts"]);
  assert.deepEqual(matchFiles(files, ["날씨", "csv"]), ["날씨/표.csv".normalize("NFD")]);
  assert.deepEqual(matchFiles(files, ["cloud", "readme"]), []);
});
