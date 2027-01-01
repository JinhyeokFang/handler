import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const { GITHUB_REF_TYPE: type, GITHUB_REF_NAME: name } = process.env;
if (type === "tag" && name !== `v${version}`) {
  console.error(`The tag is ${name}, but package.json says ${version}. Change one of them so they match.`);
  process.exit(1);
}
console.log(version);
