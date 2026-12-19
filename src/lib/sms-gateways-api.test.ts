import { describe, expect, it } from "vitest";
import { BLANK_HTTP_SPEC, connectorKeys, type HttpSmsSpec } from "./sms-gateways-api";

describe("connectorKeys", () => {
  it("finds the settings and keys a connector's placeholders need, once each, in order", () => {
    const spec: HttpSmsSpec = {
      method: "POST",
      url: "https://api.example.co.ke/{{config.account}}/send",
      headers: { "X-Key": "{{ secret.apiKey }}" },
      auth: { type: "basic", username: "{{config.user}}", password: "{{secret.password}}" },
      bodyFormat: "json",
      body: { to: "{{to}}", msg: "{{message}}", nested: { again: "{{secret.apiKey}}" } },
    };
    expect(connectorKeys(spec)).toEqual({ config: ["account", "user"], secret: ["apiKey", "password"] });
  });

  it("ignores the built-in placeholders", () => {
    expect(connectorKeys({ ...BLANK_HTTP_SPEC, body: { to: "{{to_e164}}", m: "{{message}}", s: "{{sender}}", r: "{{ref}}" } })).toEqual({ config: [], secret: [] });
  });
});
