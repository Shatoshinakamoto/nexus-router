/**
 * nexusClientPresets.js — NXR-07 ready-to-copy client integration presets.
 * Zero secrets embedded: uses placeholder `<YOUR_NEXUS_ROUTER_KEY>`.
 */

export function buildClientPresets(baseUrl = "http://127.0.0.1:20128") {
  const clean = String(baseUrl).replace(/\/+$/, "");
  const v1 = clean.endsWith("/v1") ? clean : `${clean}/v1`;
  return {
    hermes: {
      name: "Hermes Agent",
      protocol: "openai",
      env: { OPENAI_BASE_URL: v1, OPENAI_API_KEY: "<YOUR_NEXUS_ROUTER_KEY>" },
      model: "nexus/auto",
    },
    openclaw: {
      name: "OpenClaw",
      protocol: "openai",
      env: { OPENAI_BASE_URL: v1, OPENAI_API_KEY: "<YOUR_NEXUS_ROUTER_KEY>" },
      model: "nexus/auto",
    },
    opencode: {
      name: "OpenCode",
      protocol: "openai",
      config: { baseURL: v1, apiKey: "<YOUR_NEXUS_ROUTER_KEY>", model: "nexus/auto" },
    },
    claudeCode: {
      name: "Claude Code",
      protocol: "anthropic",
      env: { ANTHROPIC_BASE_URL: clean, ANTHROPIC_AUTH_TOKEN: "<YOUR_NEXUS_ROUTER_KEY>" },
      model: "nexus/tier/apex",
    },
    cursor: {
      name: "Cursor",
      protocol: "openai",
      config: { baseUrl: v1, apiKey: "<YOUR_NEXUS_ROUTER_KEY>", model: "nexus/auto" },
    },
    cline: {
      name: "Cline",
      protocol: "openai",
      config: { baseUrl: v1, apiKey: "<YOUR_NEXUS_ROUTER_KEY>", model: "nexus/auto" },
    },
    nexusDesktop: {
      name: "NEXUS Desktop",
      protocol: "openai",
      config: { baseUrl: v1, apiKey: "<YOUR_NEXUS_ROUTER_KEY>", model: "nexus/auto" },
    },
  };
}
