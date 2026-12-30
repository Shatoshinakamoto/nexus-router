import { NextResponse } from "next/server";
import { filterCatalogByRangeRule } from "@omniroute/open-sse/nexus/nexusRangeCombo.js";
import {
  NO_STORE_HEADERS,
  deriveTenantId,
  getConfiguredGatewayBase,
  loadDeduplicatedCatalog,
} from "@/lib/nexusPeerRuntime";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const tenant = deriveTenantId(request);
    const { catalog, gatewayReachable } = await loadDeduplicatedCatalog(tenant);
    return NextResponse.json(
      {
        object: "list",
        gateway: getConfiguredGatewayBase(),
        gatewayReachable,
        data: catalog,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { error: "Could not load NEXUS P2P catalog." },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  let rule: unknown;
  try {
    rule = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  try {
    const tenant = deriveTenantId(request);
    const { catalog, gatewayReachable } = await loadDeduplicatedCatalog(tenant);
    const matches = filterCatalogByRangeRule(catalog, rule);
    return NextResponse.json(
      { ok: true, gatewayReachable, count: matches.length, matches },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid combo filter rule.";
    return NextResponse.json(
      { error: message.slice(0, 200) },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
}
