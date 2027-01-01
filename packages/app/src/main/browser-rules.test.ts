import assert from "node:assert/strict";
import { test } from "node:test";
import { belongsTo, bodyText, isGoogleLogin, loginCookies, mayNavigate, mayRequest, parseOpen } from "./browser-rules.js";

const OPEN = { tool: "chat-tool", reason: "대화 앱 로그인", url: "https://a.example.com/", domains: ["example.com"], storage: [{ origin: "https://app.example.com", keys: ["theme"] }] };

test("an open request is read only when every part has the expected shape", () => {
  assert.deepEqual(parseOpen(OPEN), { ...OPEN, guard: false, fresh: { cookies: [], storage: false } });
  for (const wrong of [
    { tool: "../x" },
    { reason: " " },
    { url: "file:///etc/hosts" },
    { url: "javascript:alert(1)" },
    { guard: "no" },
    { domains: ["com"] },
    { storage: [{ origin: "https://app.example.com/path" }] },
    { storage: [{ origin: "https://other.test" }] },
    { fresh: { cookies: "c" } },
  ])
    assert.throws(() => parseOpen({ ...OPEN, ...wrong }), JSON.stringify(wrong));
});

test("only web addresses are loaded and Google login is told apart by its host", () => {
  assert.deepEqual(["https://a.com", "wss://a.com", "file:///a", "chat://open", "chrome://gpu"].map(mayRequest), [true, true, false, false, false]);
  assert.deepEqual(["about:blank", "http://a.com", "chat://open", "file:///a"].map(mayNavigate), [true, true, false, false]);
  assert.deepEqual(["https://accounts.google.com/o/oauth2/v2/auth?x=1", "https://accounts.google.com.evil.com/", "https://a.com/?u=accounts.google.com"].map(isGoogleLogin), [true, false, false]);
});

test("only cookies of the named domains are handed over, in the shape Playwright reads", () => {
  assert.deepEqual([".example.com", "app.example.com", "notexample.com", "example.com.evil.com"].map((name) => belongsTo(name, ["example.com"])), [true, true, false, false]);
  const cookies = [
    { name: "c", value: "1", domain: ".example.com", path: "/", expirationDate: 10, httpOnly: true, secure: true, sameSite: "no_restriction" },
    { name: "x", value: "2", domain: "app.example.com", secure: false, sameSite: "no_restriction" },
    { name: "y", value: "3", domain: ".other.test", sameSite: "lax" },
  ];
  assert.deepEqual(loginCookies(cookies, ["example.com"]), [
    { name: "c", value: "1", domain: ".example.com", path: "/", expires: 10, httpOnly: true, secure: true, sameSite: "None" },
    { name: "x", value: "2", domain: "app.example.com", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" },
  ]);
});

test("a request body split in parts is read as one text", () => {
  const bytes = Buffer.from('{"이름":1}');
  assert.equal(bodyText([{ bytes: bytes.subarray(0, 3) }, { bytes: bytes.subarray(3) }]), '{"이름":1}');
  assert.equal(bodyText(undefined), "");
});
