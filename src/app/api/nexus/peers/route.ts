import { NextResponse } from "next/server";
import {
  NO_STORE_HEADERS,
  deriveTenantId,
  fetchGatewayJson,
  getConfiguredGatewayBase,
  getModerationStore,
} from "@/lib/nexusPeerRuntime";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const tenant = deriveTenantId(request);
    const store = getModerationStore();
    const cap = await fetchGatewayJson("/v1/peers/capabilities");
    const peers = Array.isArray(cap?.data) ? cap.data : [];
    return NextResponse.json(
      {
        ok: true,
        gateway: getConfiguredGatewayBase(),
        gatewayReachable: cap !== null,
        moderation: store.summary(tenant),
        exclude_header: store.buildExcludePeersHeader(tenant),
        peers,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { error: "Could not read peer state." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
