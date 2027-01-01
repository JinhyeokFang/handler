import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const CERT_NAME = "Handler Local Signing";
const ENTITLEMENTS = fileURLToPath(new URL("entitlements.plist", import.meta.url));
export const CERT_DAYS = 3650;
export const LOGIN_KEYCHAIN = join(homedir(), "Library", "Keychains", "login.keychain-db");
export const SIGNING_KEYCHAIN = join(homedir(), "Library", "Keychains", "handler-signing.keychain-db");
export const PASSWORD_ITEM = { service: CERT_NAME, account: "handler-signing.keychain-db" };

export function security(...args) {
  return spawnSync("/usr/bin/security", args, { encoding: "utf8" });
}

export function secretly(secret, commands) {
  const { stdout, stderr } = spawnSync("/usr/bin/security", ["-i"], { input: `${commands.join("\n")}\n`, encoding: "utf8" });
  const complaint = `${stdout}\n${stderr}`.split("\n").find((line) => /^security: |returned -?\d+/.test(line));
  if (complaint) throw new Error(complaint.replaceAll(secret, "***"));
}

export function certificateHash() {
  if (!existsSync(SIGNING_KEYCHAIN)) return null;
  const found = security("find-certificate", "-c", CERT_NAME, "-Z", SIGNING_KEYCHAIN);
  return /^SHA-1 hash: ([0-9A-F]{40})$/m.exec(found.stdout)?.[1] ?? null;
}

export function hasPasswordItem() {
  return security("find-generic-password", "-s", PASSWORD_ITEM.service, "-a", PASSWORD_ITEM.account, LOGIN_KEYCHAIN).status === 0;
}

export function unlockSigningKeychain() {
  const read = security("find-generic-password", "-s", PASSWORD_ITEM.service, "-a", PASSWORD_ITEM.account, "-w", LOGIN_KEYCHAIN);
  const password = read.stdout.trim();
  if (read.status !== 0 || !password) throw new Error(`Couldn't read the item "${PASSWORD_ITEM.service}" from the login keychain`);
  secretly(password, [`unlock-keychain -p ${password} "${SIGNING_KEYCHAIN}"`]);
}

export function lockSigningKeychain() {
  security("lock-keychain", SIGNING_KEYCHAIN);
}

export function designatedRequirement(appPath) {
  const { stdout } = spawnSync("/usr/bin/codesign", ["-d", "-r-", appPath], { encoding: "utf8" });
  return /^(?:# )?designated => (.*)$/m.exec(stdout)?.[1] ?? null;
}

export function signApp(appPath) {
  const sign = (...args) => execFileSync("/usr/bin/codesign", ["--force", "--deep", "--timestamp=none", "--entitlements", ENTITLEMENTS, ...args, appPath], { stdio: "inherit" });
  if (existsSync(SIGNING_KEYCHAIN)) {
    const hash = certificateHash();
    if (!hash) throw new Error(`${SIGNING_KEYCHAIN} has no certificate named "${CERT_NAME}"`);
    unlockSigningKeychain();
    try {
      sign("--keychain", SIGNING_KEYCHAIN, "--sign", hash);
    } finally {
      lockSigningKeychain();
    }
    console.log(`Signed with the certificate "${CERT_NAME}"`);
  } else {
    sign("--sign", "-");
    console.log(`Signed without a certificate, because "${CERT_NAME}" doesn't exist. macOS will ask for permissions again after every update. Create one with npm run signing`);
  }
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
  console.log(`Designated requirement: ${designatedRequirement(appPath)}`);
}
