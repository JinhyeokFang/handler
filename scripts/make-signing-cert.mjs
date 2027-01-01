import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CERT_DAYS,
  CERT_NAME,
  LOGIN_KEYCHAIN,
  PASSWORD_ITEM,
  SIGNING_KEYCHAIN,
  certificateHash,
  hasPasswordItem,
  lockSigningKeychain,
  secretly,
  security,
  unlockSigningKeychain,
} from "./signing.mjs";

function stop(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function keychainSettings() {
  return security("list-keychains").stdout + security("default-keychain").stdout;
}

function create() {
  const password = randomBytes(24).toString("hex");
  const work = mkdtempSync(join(tmpdir(), "handler-signing-"));
  const key = join(work, "key.pem");
  const cert = join(work, "cert.pem");
  const bundle = join(work, "identity.p12");
  const request = join(work, "request.cnf");
  const openssl = (...args) => execFileSync("/usr/bin/openssl", args, { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, SIGNING_PASSWORD: password } });
  const umask = process.umask(0o077);
  let finished = false;
  try {
    writeFileSync(
      request,
      `[req]
distinguished_name = name
x509_extensions = extensions
prompt = no
[name]
CN = ${CERT_NAME}
[extensions]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
`,
    );
    openssl("req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", String(CERT_DAYS), "-config", request, "-keyout", key, "-out", cert);
    openssl("pkcs12", "-export", "-inkey", key, "-in", cert, "-name", CERT_NAME, "-out", bundle, "-passout", "env:SIGNING_PASSWORD");
    secretly(password, [
      `create-keychain -p ${password} "${SIGNING_KEYCHAIN}"`,
      `unlock-keychain -p ${password} "${SIGNING_KEYCHAIN}"`,
      `set-keychain-settings -l -u -t 3600 "${SIGNING_KEYCHAIN}"`,
      `import "${bundle}" -k "${SIGNING_KEYCHAIN}" -f pkcs12 -P ${password} -x -T /usr/bin/codesign`,
      `set-key-partition-list -S apple-tool:,apple: -s -k ${password} "${SIGNING_KEYCHAIN}"`,
    ]);
    if (!certificateHash()) throw new Error("The certificate wasn't added to the keychain");
    secretly(password, [`add-generic-password -s "${PASSWORD_ITEM.service}" -a "${PASSWORD_ITEM.account}" -w ${password} "${LOGIN_KEYCHAIN}"`]);
    finished = true;
  } finally {
    process.umask(umask);
    rmSync(work, { recursive: true, force: true });
    if (!finished && existsSync(SIGNING_KEYCHAIN)) security("delete-keychain", SIGNING_KEYCHAIN);
  }
}

if (existsSync(SIGNING_KEYCHAIN)) {
  const hash = certificateHash();
  if (!hash) stop(`${SIGNING_KEYCHAIN} has no certificate named "${CERT_NAME}". Nothing was changed, because a new one would reset every permission you've granted`);
  try {
    unlockSigningKeychain();
  } catch (error) {
    stop(`${error.message}. Nothing was changed, because a new certificate would reset every permission you've granted`);
  }
  lockSigningKeychain();
  console.log(`✓ The certificate "${CERT_NAME}" already exists (SHA-1 ${hash})`);
} else {
  if (!existsSync(LOGIN_KEYCHAIN)) stop(`${LOGIN_KEYCHAIN} doesn't exist, so there is nowhere to keep the password`);
  if (hasPasswordItem()) stop(`The login keychain has the item "${PASSWORD_ITEM.service}", but ${SIGNING_KEYCHAIN} is missing. Restore the deleted keychain, or delete the item first to start over. Starting over resets every permission you've granted`);
  const before = keychainSettings();
  try {
    create();
    unlockSigningKeychain();
  } catch (error) {
    stop(`Couldn't create the certificate: ${error.message}`);
  }
  lockSigningKeychain();
  if (keychainSettings() !== before) stop("The keychain search list or the default keychain has changed");
  console.log(`✓ Created the certificate "${CERT_NAME}" (SHA-1 ${certificateHash()}, ${CERT_DAYS} days)`);
}
