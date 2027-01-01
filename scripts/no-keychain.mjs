import { delimiter } from "node:path";
import { noKeychain } from "./own-home.mjs";
import { tmpRoot } from "./test-env.mjs";

process.env.PATH = [noKeychain(tmpRoot), process.env.PATH].join(delimiter);
