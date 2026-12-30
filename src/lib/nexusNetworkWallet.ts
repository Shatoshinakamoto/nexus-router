/**
 * nexusNetworkWallet.ts — Encrypted local spending wallet for optional paid nexus-p2p-network jobs (NSR-32).
 *
 * Adapted from 9Router `src/lib/networkWallet.js` for OmniRoute's `resolveDataDir()` and optional
 * `@noble/curves` / `@noble/hashes` dependencies (loaded lazily only when generating/importing keys).
 *
 * Free-peer routing (`max_price_micro_usd: 0`) never requires or touches this wallet.
 *
 * Security controls:
 *   - CWE-312 / NIST SC-28: spending key encrypted at rest with AES-256-GCM + random 96-bit IV.
 *   - CWE-732 / CWE-59: files created 0600 via exclusive temp file + fsync + atomic rename; symlinks refused.
 *   - CWE-532: secret key is never returned by status() and never logged.
 *   - CWE-362: all mutations run under one in-process mutex lock.
 *   - CWE-20: passport values and gateway quote-key pins are strictly allow-list validated.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveDataDir } from "@/lib/dataPaths";

const WALLET_FILE = "network-wallet.json";
const KEY_FILE = "network-wallet.key";
const MAX_SPENDS = 1000;
const MAX_PINS = 64;
const MAX_MICRO = 1_000_000_000_000;
const HEX64 = /^[0-9a-f]{64}$/;
const SESSION_DEPOSIT_MIN = 10_000;
const SESSION_DEPOSIT_MAX = 10_000_000;

export const WALLET_CHAINS = Object.freeze([
  "ethereum",
  "polygon",
  "arbitrum",
  "optimism",
  "base",
  "avalanche",
  "bnb_smart_chain",
  "zksync_era",
  "linea",
  "scroll",
  "kite_l1",
  "solana",
]);

export interface WalletPassport {
  enabled: boolean;
  maxPerRequestMicroUsd: number;
  maxPerDayMicroUsd: number;
  expiresAt: number;
  chains: string[];
  sessionDepositMicroUsd: number;
}

export const DEFAULT_PASSPORT: Readonly<WalletPassport> = Object.freeze({
  enabled: false,
  maxPerRequestMicroUsd: 50_000,
  maxPerDayMicroUsd: 1_000_000,
  expiresAt: 0,
  chains: ["base"],
  sessionDepositMicroUsd: 0,
});

interface SealedBox {
  iv: string;
  tag: string;
  ct: string;
}

interface WalletRecord {
  family: "evm";
  address: string;
  solanaAddress?: string;
  sealed: SealedBox;
  createdAt: number;
}

interface SpendRecord {
  id: string;
  day: string;
  at: number;
  micro: number;
  quoteId?: string;
  gateway?: string;
  status: "reserved" | "paid" | "unconfirmed" | "released";
  transaction?: string;
}

interface SessionRecord {
  id: string;
  depositMicroUsd: number;
  balanceMicroUsd?: number;
  expiresAt: number;
  receiptId?: string;
}

interface WalletState {
  version: 1;
  wallet: WalletRecord | null;
  passport: WalletPassport;
  pins: Record<string, string>;
  spends: SpendRecord[];
  sessions: Record<string, SessionRecord>;
}

let lock: Promise<unknown> = Promise.resolve();
function withLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function walletDir(): string {
  return process.env.NETWORK_WALLET_DIR || resolveDataDir();
}

function utcDay(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 10);
}

function syncDirectory(directory: string): void {
  if (process.platform === "win32") return;
  const fd = fs.openSync(directory, fs.constants.O_RDONLY);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function writePrivate(file: string, data: string): void {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${crypto.randomBytes(12).toString("hex")}.tmp`;
  const bytes = Buffer.from(data, "utf8");
  let renamed = false;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      let offset = 0;
      while (offset < bytes.length) {
        const written = fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
        if (written <= 0) throw new Error("Wallet file write made no progress.");
        offset += written;
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
    renamed = true;
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // Windows permissions inherit from parent directory.
    }
    syncDirectory(directory);
  } finally {
    if (!renamed) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Best-effort cleanup.
      }
    }
  }
}

function readPrivate(file: string, maxBytes: number): string {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.size > maxBytes) {
    throw new Error("Wallet state must be a bounded regular file.");
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY);
  try {
    const opened = fs.fstatSync(fd);
    const current = fs.statSync(file);
    if (
      !opened.isFile() ||
      opened.size > maxBytes ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino
    ) {
      throw new Error("Wallet state changed while opening.");
    }
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    if (offset > maxBytes) throw new Error("Wallet state exceeds byte limit.");
    return buffer.subarray(0, offset).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function encKey(): Buffer {
  const file = path.join(walletDir(), KEY_FILE);
  if (fs.existsSync(file)) {
    const raw = readPrivate(file, 128).trim();
    if (!HEX64.test(raw)) throw new Error("network-wallet.key is damaged.");
    return Buffer.from(raw, "hex");
  }
  const key = crypto.randomBytes(32);
  try {
    writePrivate(file, key.toString("hex") + "\n");
    return key;
  } catch (err) {
    key.fill(0);
    throw err;
  }
}

function seal(secret: Uint8Array): SealedBox {
  const iv = crypto.randomBytes(12);
  const key = encKey();
  try {
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
    return {
      iv: iv.toString("hex"),
      tag: cipher.getAuthTag().toString("hex"),
      ct: ciphertext.toString("hex"),
    };
  } finally {
    key.fill(0);
  }
}

function loadState(): WalletState {
  const file = path.join(walletDir(), WALLET_FILE);
  if (!fs.existsSync(file)) {
    return {
      version: 1,
      wallet: null,
      passport: { ...DEFAULT_PASSPORT, chains: [...DEFAULT_PASSPORT.chains] },
      pins: {},
      spends: [],
      sessions: {},
    };
  }
  const parsed = JSON.parse(readPrivate(file, 4 * 1024 * 1024)) as Partial<WalletState>;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.version !== 1) {
    throw new Error("network-wallet.json has an unsupported format.");
  }
  const spends = Array.isArray(parsed.spends) ? parsed.spends : [];
  if (spends.length > MAX_SPENDS) {
    throw new Error("network-wallet.json spend history exceeds cap.");
  }
  return {
    version: 1,
    wallet: parsed.wallet ?? null,
    passport: {
      ...DEFAULT_PASSPORT,
      ...(parsed.passport || {}),
      chains: Array.isArray(parsed.passport?.chains)
        ? parsed.passport.chains
        : [...DEFAULT_PASSPORT.chains],
    },
    pins: parsed.pins && typeof parsed.pins === "object" && !Array.isArray(parsed.pins) ? parsed.pins : {},
    spends,
    sessions:
      parsed.sessions && typeof parsed.sessions === "object" && !Array.isArray(parsed.sessions)
        ? parsed.sessions
        : {},
  };
}

function saveState(state: WalletState): void {
  writePrivate(path.join(walletDir(), WALLET_FILE), JSON.stringify(state, null, 2));
}

export function gatewayId(baseUrl: string): string {
  const u = new URL(String(baseUrl));
  return `${u.protocol}//${u.host}`.toLowerCase();
}

export function getWalletStatus(nowSec = Math.floor(Date.now() / 1000)) {
  const w = loadState();
  const day = utcDay(nowSec);
  const spentTodayMicroUsd = w.spends
    .filter((s) => s.day === day && s.status !== "released")
    .reduce((n, s) => n + (Number.isSafeInteger(s.micro) ? s.micro : 0), 0);
  return {
    address: w.wallet?.address || null,
    chainFamily: w.wallet ? "evm" : null,
    solanaAddress: w.wallet?.solanaAddress || null,
    passport: w.passport,
    walletChains: [...WALLET_CHAINS],
    pins: w.pins,
    spentTodayMicroUsd,
    sessions: w.sessions,
    spends: w.spends.slice(-100).reverse(),
  };
}

async function deriveWalletAddresses(sk: Uint8Array): Promise<{ address: string; solanaAddress: string }> {
  try {
    const [{ evmAddress }, { solanaAddress }] = await Promise.all([
      import("@omniroute/open-sse/nexus/nexusPay.js"),
      import("@omniroute/open-sse/nexus/nexusPaySolana.js"),
    ]);
    return { address: evmAddress(sk), solanaAddress: solanaAddress(sk) };
  } catch {
    throw new Error(
      "Optional wallet crypto packages (@noble/curves, @noble/hashes) are not installed. Re-install without --omit=optional."
    );
  }
}

export function createOrImportWallet(secretHex: string | null): Promise<{ address: string }> {
  return withLock(async () => {
    const w = loadState();
    if (w.wallet) throw new Error("A wallet already exists. Remove it first.");
    let sk: Uint8Array | undefined;
    try {
      if (secretHex) {
        const h = String(secretHex).trim().toLowerCase().replace(/^0x/, "");
        if (!HEX64.test(h)) throw new Error("A spending key must be 64 hex characters.");
        sk = Uint8Array.from(Buffer.from(h, "hex"));
      } else {
        sk = Uint8Array.from(crypto.randomBytes(32));
      }
      const { address, solanaAddress } = await deriveWalletAddresses(sk);
      const sealed = seal(sk);
      w.wallet = {
        family: "evm",
        address,
        solanaAddress,
        sealed,
        createdAt: Math.floor(Date.now() / 1000),
      };
      saveState(w);
      return { address };
    } finally {
      sk?.fill(0);
    }
  });
}

export function removeWallet(): Promise<void> {
  return withLock(() => {
    const w = loadState();
    w.wallet = null;
    w.passport.enabled = false;
    saveState(w);
    const keyFile = path.join(walletDir(), KEY_FILE);
    try {
      fs.unlinkSync(keyFile);
      syncDirectory(walletDir());
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
  });
}

export function updatePassport(patch: Partial<WalletPassport>): Promise<WalletPassport> {
  return withLock(() => {
    const w = loadState();
    const p: WalletPassport = { ...w.passport, chains: [...w.passport.chains] };
    if ("enabled" in patch) p.enabled = patch.enabled === true;
    for (const k of [
      "maxPerRequestMicroUsd",
      "maxPerDayMicroUsd",
      "expiresAt",
      "sessionDepositMicroUsd",
    ] as const) {
      if (k in patch) {
        const v = Number(patch[k]);
        if (!Number.isSafeInteger(v) || v < 0 || (k !== "expiresAt" && v > MAX_MICRO)) {
          throw new Error(`${k} must be a whole number in range.`);
        }
        p[k] = v;
      }
    }
    if ("chains" in patch) {
      const chains = patch.chains;
      if (
        !Array.isArray(chains) ||
        chains.length > 13 ||
        new Set(chains).size !== chains.length ||
        !chains.every((c) => typeof c === "string" && WALLET_CHAINS.includes(c))
      ) {
        throw new Error("chains must be supported chain names without duplicates.");
      }
      p.chains = chains;
    }
    if (p.maxPerRequestMicroUsd > p.maxPerDayMicroUsd) {
      throw new Error("The per-request limit cannot exceed the daily limit.");
    }
    if (
      p.sessionDepositMicroUsd &&
      (p.sessionDepositMicroUsd < SESSION_DEPOSIT_MIN || p.sessionDepositMicroUsd > SESSION_DEPOSIT_MAX)
    ) {
      throw new Error("A session deposit must be between 0.01 and 10 USD (or 0 for off).");
    }
    if (p.sessionDepositMicroUsd > p.maxPerDayMicroUsd) {
      throw new Error("The session deposit cannot exceed the daily limit.");
    }
    if (p.enabled && !w.wallet) {
      throw new Error("Create or import a wallet before switching paid use on.");
    }
    w.passport = p;
    saveState(w);
    return p;
  });
}

export function pinGatewayKey(baseUrl: string, pubHex: string | null): Promise<Record<string, string>> {
  return withLock(() => {
    const w = loadState();
    const id = gatewayId(baseUrl);
    if (pubHex === null) {
      delete w.pins[id];
    } else {
      const h = String(pubHex).trim().toLowerCase();
      if (!HEX64.test(h)) throw new Error("A gateway payment key must be 64 hex characters.");
      if (!(id in w.pins) && Object.keys(w.pins).length >= MAX_PINS) {
        throw new Error("Too many pinned gateways.");
      }
      w.pins[id] = h;
    }
    saveState(w);
    return w.pins;
  });
}
