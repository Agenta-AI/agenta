import { trustedApiBase } from "../apiBase.ts";
import { tenantDispatcher } from "./ssrf-guard.ts";

// Only the configured API address is called directly.
export const fetchApi: typeof fetch = (input, init) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (url.startsWith(trustedApiBase() + "/")) return fetch(input, init);
  return fetch(input, {
    ...init,
    dispatcher: tenantDispatcher(),
    redirect: init?.redirect === "error" ? "error" : "manual",
  });
};
