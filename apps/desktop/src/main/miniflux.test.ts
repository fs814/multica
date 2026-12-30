// @vitest-environment node
import type { Session } from "electron";
import { expect, it, vi } from "vitest";
import { loginGuard, signIn } from "./miniflux";

vi.mock("electron", () => ({ BrowserWindow: vi.fn(), session: {}, shell: {} }));

const root = new URL("https://reader.example.org:8443/");
const login = { root, username: "test", password: "test&only+value" };

it("only permits a single POST to the exact configured login endpoint", () => {
  const allow = loginGuard(root);
  expect(allow("GET", root.href)).toBe(true);
  expect(allow("GET", "https://other.example.org/")).toBe(false);
  expect(allow("POST", "http://reader.example.org:8443/login")).toBe(false);
  expect(allow("POST", "https://reader.example.org/login")).toBe(false);
  expect(allow("POST", root.href + "other")).toBe(false);
  expect(allow("POST", root.href + "login")).toBe(true);
  expect(allow("POST", root.href + "login")).toBe(false);
  expect(allow("GET", root.href + "unread")).toBe(true);
});

it("keeps the CSRF token and credentials in the POST body in the same session", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response('<input value="token" type="hidden" name="csrf">'))
    .mockResolvedValueOnce(new Response('<a href="/logout">Sign out</a>'));
  const onBeforeRequest = vi.fn();
  await signIn({ fetch, webRequest: { onBeforeRequest } } as unknown as Session, login);
  expect(fetch).toHaveBeenCalledTimes(2);
  const [url, options] = fetch.mock.calls[1]!;
  expect(url).toBe(root.href + "login");
  expect(options.method).toBe("POST");
  expect(options.credentials).toBe("include");
  expect(Object.fromEntries(new URLSearchParams(options.body))).toEqual({
    username: login.username, password: login.password, csrf: "token", redirect_url: "/unread",
  });
  expect(onBeforeRequest).toHaveBeenLastCalledWith(null);
});

it("does not submit credentials if the form token is missing", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response("not a login form"));
  const onBeforeRequest = vi.fn();
  await expect(signIn({ fetch, webRequest: { onBeforeRequest } } as unknown as Session, login))
    .rejects.toThrow("Missing Miniflux login form");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(onBeforeRequest).toHaveBeenLastCalledWith(null);
});
