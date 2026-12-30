import { NextResponse } from "next/server";
import { createOrImportWallet, removeWallet } from "@/lib/nexusNetworkWallet";
import { isLoopbackRequest } from "@/shared/utils/apiAuth";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Loopback-only spending key lifecycle (CWE-319, CWE-352, CWE-532):
 * secret keys never echo back in responses or logs, and remote callers are refused.
 */
export async function POST(request: Request) {
  if (!isLoopbackRequest(request)) {
    return NextResponse.json(
      { error: "Wallet key changes are only allowed from localhost." },
      { status: 403, headers: NO_STORE }
    );
  }
  let body: { action?: unknown; secretKeyHex?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }
  if (body?.action !== "create" && body?.action !== "import") {
    return NextResponse.json(
      { error: 'action must be "create" or "import".' },
      { status: 400, headers: NO_STORE }
    );
  }
  if (body.action === "import" && typeof body.secretKeyHex !== "string") {
    return NextResponse.json(
      { error: "secretKeyHex is required to import." },
      { status: 400, headers: NO_STORE }
    );
  }
  try {
    const { address } = await createOrImportWallet(
      body.action === "import" ? (body.secretKeyHex as string) : null
    );
    return NextResponse.json({ address }, { headers: NO_STORE });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not save the key.";
    return NextResponse.json({ error: msg.slice(0, 200) }, { status: 400, headers: NO_STORE });
  }
}

export async function DELETE(request: Request) {
  if (!isLoopbackRequest(request)) {
    return NextResponse.json(
      { error: "Wallet key removal is only allowed from localhost." },
      { status: 403, headers: NO_STORE }
    );
  }
  try {
    await removeWallet();
    return NextResponse.json({ removed: true }, { headers: NO_STORE });
  } catch {
    return NextResponse.json(
      { error: "Could not remove the wallet." },
      { status: 500, headers: NO_STORE }
    );
  }
}
