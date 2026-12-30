import { RawMember } from "./tginvite-filter";
import { reconcileInviteToChannelResult } from "./tginvite-invite-policy";

const SOLANA_CANDIDATE_RE = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;
const EVM_CONTRACT_RE = /(?<![0-9a-fA-F])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;
const SOLANA_CONTEXT_RE = /\b(?:solana|\$sol|raydium|jupiter|orca|phantom|solscan|spl\s*token|pump\.fun|pumpfun|dexscreener|birdeye|gmgn|photon|bullx)\b/i;
const MEME_CONTEXT_RE = /\b(?:memecoin|meme\s*coin|meme\s*token|bonk|dogwifhat|\$wif|pepe|degen|ape|cto|moonshot|shitcoin)\b/i;
const CALL_CONTEXT_RE = /\b(?:call|calling|caller|gem|alpha|entry|buy|send(?:ing)?|ape|aping|moon|100x|50x|20x|10x|launch|market\s*cap|mcap|ca|contract)\b/i;
const PUMPFUN_RE = /(?:pump\.fun|pumpfun)/i;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export const PENDING_LOGIN_TTL_MS = 10 * 60 * 1000;

/** Reject stale code/password flows; Telegram codes themselves may expire sooner. */
export function isPendingLoginExpired(
  createdAt: number,
  now = Date.now(),
): boolean {
  return !Number.isFinite(createdAt) ||
    now < createdAt ||
    now - createdAt >= PENDING_LOGIN_TTL_MS;
}

interface PendingAuth {
  createdAt: number;
  leaseToken: string;
  generation: number;
  apiId: number;
  apiHash: string;
  phoneNumber: string;
  phoneCodeHash: string;
  isCodeViaApp: boolean;
  client: Record<string, unknown>;
}
const clients = new Map<string, Record<string, unknown>>();
const pendingAuthByOwner = new Map<string, PendingAuth>();
const inFlightLoginCodes = new Set<string>();

export interface MTProtoConfig {
  apiId: number;
  apiHash: string;
  sessionString?: string;
  phoneNumber?: string;
}

export interface RecentChannelAnalysis {
  channel: string;
  messagesAnalyzed: number;
  signalMessages: number;
  solanaMessages: number;
  memecoinMessages: number;
  callMessages: number;
  contractMessages: number;
  pumpfunMessages: number;
  solanaContracts: string[];
  evmContracts: string[];
  essenceScore: number;
  verdict: "strong" | "medium" | "weak" | "reject";
  reasons: string[];
}

export function normalizeChannelInput(input: string): string | null {
  const parsed = parseChannelInput(input);
  if (!parsed) return null;
  return parsed.kind === "invite" ? `https://t.me/+${parsed.hash}` : parsed.value;
}

type ParsedChannelInput =
  | { kind: "username"; value: string }
  | { kind: "invite"; hash: string };

function parseChannelInput(input: string): ParsedChannelInput | null {
  const raw = input.trim();
  if (!raw) return null;

  const withoutProtocol = raw.replace(/^https?:\/\//i, "").replace(/^tg:\/\//i, "");
  const inviteMatch = withoutProtocol.match(/^(?:www\.)?t\.me\/(?:joinchat\/|\+)([^/?#\s]+)/i);
  if (inviteMatch) return { kind: "invite", hash: inviteMatch[1] };

  const usernameMatch = withoutProtocol.match(/^(?:www\.)?(?:t\.me|telegram\.me)\/([^/?#\s]+)/i);
  const candidate = (usernameMatch ? usernameMatch[1] : withoutProtocol).replace(/^@/, "").trim();
  if (!candidate || candidate.includes(" ")) return null;

  return { kind: "username", value: candidate };
}

function getString(user: Record<string, unknown>, snake: string, camel: string): string | undefined {
  const value = user[snake] ?? user[camel];
  return value === undefined || value === null ? undefined : String(value);
}

function getBoolean(user: Record<string, unknown>, snake: string, camel: string): boolean {
  return Boolean(user[snake] ?? user[camel]);
}

function getNumber(user: Record<string, unknown>, snake: string, camel: string): number | undefined {
  const value = user[snake] ?? user[camel];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (value && typeof value === "object" && "value" in value) return Number((value as { value: unknown }).value);
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function decodeBase58(value: string): Uint8Array {
  let bytes = [0];
  for (const char of value) {
    const index = BASE58_ALPHABET.indexOf(char);
    if (index < 0) throw new Error("Invalid base58");
    let carry = index;
    for (let i = 0; i < bytes.length; i += 1) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const char of value) {
    if (char === "1") bytes.push(0);
    else break;
  }
  return Uint8Array.from(bytes.reverse());
}

function isSolanaAddress(value: string): boolean {
  try {
    return decodeBase58(value).length === 32;
  } catch {
    return false;
  }
}

function unique<T>(values: T[]): T[] {
  return Array.from(new Set(values));
}

function analyzeMessageText(text: string): {
  signal: boolean;
  solana: boolean;
  memecoin: boolean;
  call: boolean;
  contract: boolean;
  pumpfun: boolean;
  solanaContracts: string[];
  evmContracts: string[];
} {
  const solanaContracts = unique((text.match(SOLANA_CANDIDATE_RE) || []).filter(isSolanaAddress));
  const evmContracts = unique((text.match(EVM_CONTRACT_RE) || []).map((item) => item.toLowerCase()));
  const solana = SOLANA_CONTEXT_RE.test(text) || solanaContracts.length > 0;
  const memecoin = MEME_CONTEXT_RE.test(text);
  const call = CALL_CONTEXT_RE.test(text) && (solana || memecoin || solanaContracts.length > 0 || evmContracts.length > 0);
  const pumpfun = PUMPFUN_RE.test(text);
  const contract = solanaContracts.length > 0 || evmContracts.length > 0;
  return {
    signal: solana || memecoin || call || pumpfun || contract,
    solana,
    memecoin,
    call,
    contract,
    pumpfun,
    solanaContracts,
    evmContracts,
  };
}

function scoreRecentAnalysis(analysis: Omit<RecentChannelAnalysis, "essenceScore" | "verdict" | "reasons">): Pick<RecentChannelAnalysis, "essenceScore" | "verdict" | "reasons"> {
  const score = Math.min(
    100,
    Math.log1p(analysis.solanaContracts.length) / Math.log1p(5) * 32
      + Math.log1p(analysis.pumpfunMessages) / Math.log1p(3) * 18
      + Math.log1p(analysis.callMessages) / Math.log1p(8) * 18
      + Math.log1p(analysis.memecoinMessages) / Math.log1p(12) * 14
      + Math.log1p(analysis.solanaMessages) / Math.log1p(10) * 12
      + (analysis.messagesAnalyzed > 0 ? (analysis.contractMessages / analysis.messagesAnalyzed) * 6 : 0)
  );
  const rounded = Math.round(score * 10) / 10;
  const reasons: string[] = [];
  if (analysis.solanaContracts.length) reasons.push(`${analysis.solanaContracts.length} Solana contract(s) in last 100`);
  if (analysis.pumpfunMessages) reasons.push(`${analysis.pumpfunMessages} pump.fun signal(s)`);
  if (analysis.callMessages) reasons.push(`${analysis.callMessages} call/entry signal(s)`);
  if (analysis.memecoinMessages) reasons.push(`${analysis.memecoinMessages} meme coin signal(s)`);
  if (!reasons.length) reasons.push("No strong Solana meme contract behavior in last 100 messages");
  return {
    essenceScore: rounded,
    verdict: rounded >= 70 ? "strong" : rounded >= 45 ? "medium" : rounded >= 20 ? "weak" : "reject",
    reasons,
  };
}

export function toRawMember(user: Record<string, unknown>): RawMember | null {
  const type = String(user._ || user.className || "");
  if (type && !/^(user|User)$/i.test(type)) return null;

  const id = getNumber(user, "id", "id");
  if (!id) return null;

  const photo = user.photo as Record<string, unknown> | undefined;
  const member: RawMember = {
    id,
    username: getString(user, "username", "username"),
    firstName: getString(user, "first_name", "firstName"),
    lastName: getString(user, "last_name", "lastName"),
    // Do not expose contact information to the browser or analytics exports.
    isBot: getBoolean(user, "bot", "bot"),
    isPremium: getBoolean(user, "premium", "premium"),
    isScam: getBoolean(user, "scam", "scam"),
    isFake: getBoolean(user, "fake", "fake"),
    isRestricted: getBoolean(user, "restricted", "restricted"),
    photo: photo ? { isPersonal: Boolean(photo.personal) } : undefined,
    langCode: getString(user, "lang_code", "langCode"),
    restrictionReason: undefined,
    // MTProto access hashes are credentials for user operations, not profile metadata.
    lastSeen: undefined,
    createdAt: undefined,
  };

  const status = user.status as Record<string, unknown> | undefined;
  if (status) {
    const statusType = String(status._ || status.className || "");
    if (/userStatusOnline/i.test(statusType)) {
      member.lastSeen = new Date();
    } else if (/userStatusOffline/i.test(statusType)) {
      const wasOnline = getNumber(status, "was_online", "wasOnline");
      if (wasOnline) member.lastSeen = new Date(wasOnline * 1000);
    }
    // Telegram approximate statuses deliberately remain unknown, not fabricated dates.
  }

  // User.date is not a verified account-registration timestamp.
  // Keep createdAt unset unless trustworthy provenance is added.
  return member;
}

type TelegramClientLike = Record<string, unknown> & {
  connected?: boolean;
  connect?: () => Promise<void>;
  disconnect?: () => Promise<void>;
  checkAuthorization?: () => Promise<boolean>;
};

async function ensureConnected(tgClient: TelegramClientLike): Promise<void> {
  if (!tgClient.connected && typeof tgClient.connect === "function") {
    await tgClient.connect();
  }
}

async function resolveChannelEntity(
  tgClient: {
    getEntity: (input: string) => Promise<unknown>;
    invoke: (query: unknown) => Promise<unknown>;
  },
  channelInput: string
): Promise<unknown> {
  const parsed = parseChannelInput(channelInput);
  if (!parsed) {
    throw new Error("Invalid channel link or username");
  }

  if (parsed.kind === "username") {
    return tgClient.getEntity(parsed.value);
  }

  const { Api } = await import("teleproto");
  const checked = await tgClient.invoke(new Api.messages.CheckChatInvite({ hash: parsed.hash }));
  const checkedObj = checked as { chat?: unknown; className?: string; _: string };
  if (checkedObj.chat) {
    return checkedObj.chat;
  }

  // Resolving a link must not join a private chat as a side effect.
  throw new Error("This chat requires membership. Join it manually in Telegram before parsing.");
}

export async function createClient(config: MTProtoConfig, ownerId: string): Promise<Record<string, unknown>> {
  const { TelegramClient } = await import("teleproto");
  const { StringSession } = await import("teleproto/sessions");

  const session = new StringSession(config.sessionString || "");
  const tgClient = new TelegramClient(session, config.apiId, config.apiHash, {
    connectionRetries: 5,
    retryDelay: 1000,
    autoReconnect: true,
  });

  const clientInstance = tgClient as unknown as Record<string, unknown>;
  setClient(clientInstance, ownerId);
  return clientInstance;
}

export async function startClient(
  tgClient: Record<string, unknown>,
  phoneNumber: string
): Promise<string> {
  const client = tgClient as { start: (opts: Record<string, unknown>) => Promise<void>; session: { save: () => string } };
  await client.start({
    phoneNumber: async () => phoneNumber,
    phoneCode: async () => {
      throw new Error("Phone code required — implement interactive input");
    },
    onError: (err: unknown) => console.error("MTProto error:", err),
  });

  return client.session.save();
}

export async function sendLoginCode(config: MTProtoConfig & { phoneNumber: string }, ownerId: string, leaseToken: string, generation: number): Promise<{ isCodeViaApp: boolean }> {
  if (!Number.isSafeInteger(generation) || generation < 0) throw new Error("Invalid Telegram session generation");
  if (!leaseToken || leaseToken.length < 32) throw new Error("Shared Telegram login lease required");
  // Block read-only status/resolution requests from tearing down a socket
  // while sendCode is still awaiting Telegram's code-delivery response.
  inFlightLoginCodes.add(ownerId);
  // A new challenge invalidates any existing pending login for this owner.
  // Disconnect the old Telegram client before replacing it to avoid orphaned sockets.
  try {
    await clearClient(ownerId);
    const tgClient = await createClient(config, ownerId);
    const typedClient = tgClient as TelegramClientLike & {
      sendCode: (
        credentials: { apiId: number; apiHash: string },
        phoneNumber: string
      ) => Promise<{ phoneCodeHash: string; isCodeViaApp: boolean }>;
    };
    await ensureConnected(typedClient);
    const result = await typedClient.sendCode(
      { apiId: config.apiId, apiHash: config.apiHash },
      config.phoneNumber
    );

    const challenge: PendingAuth = {
      createdAt: Date.now(),
      leaseToken,
      generation,
      apiId: config.apiId,
      apiHash: config.apiHash,
      phoneNumber: config.phoneNumber,
      phoneCodeHash: result.phoneCodeHash,
      isCodeViaApp: result.isCodeViaApp,
      client: tgClient,
    };
    pendingAuthByOwner.set(ownerId, challenge);

    const cleanup = setTimeout(() => {
      if (pendingAuthByOwner.get(ownerId) === challenge) {
        void clearClient(ownerId);
      }
    }, PENDING_LOGIN_TTL_MS);
    cleanup.unref?.();

    return { isCodeViaApp: result.isCodeViaApp };
  } catch (error) {
    // Failed sendCode/connect must not retain a live socket or a stale challenge.
    await clearClient(ownerId);
    throw error;
  } finally {
    inFlightLoginCodes.delete(ownerId);
  }
}

export function getPendingLoginLease(ownerId: string): { token: string; generation: number } | null {
  const challenge = pendingAuthByOwner.get(ownerId);
  return challenge && !isPendingLoginExpired(challenge.createdAt)
    ? { token: challenge.leaseToken, generation: challenge.generation }
    : null;
}

export function hasTGInviteLoginInProgress(ownerId: string): boolean {
  return inFlightLoginCodes.has(ownerId) || getPendingLoginLease(ownerId) !== null;
}

export async function completeLogin(params: {
  phoneCode?: string;
  password?: string;
}, ownerId: string): Promise<{ sessionString: string; apiId: number; apiHash: string }> {
  const pendingAuth = pendingAuthByOwner.get(ownerId);
  if (!pendingAuth) {
    throw new Error("No pending Telegram login. Send code first.");
  }
  if (isPendingLoginExpired(pendingAuth.createdAt)) {
    await clearClient(ownerId);
    throw new Error("Telegram login expired. Send a new code.");
  }

  const { Api } = await import("teleproto");
  const typedClient = pendingAuth.client as TelegramClientLike & {
    invoke: (query: unknown) => Promise<unknown>;
    signInWithPassword: (
      credentials: { apiId: number; apiHash: string },
      authParams: { password?: () => Promise<string>; onError: (err: Error) => void }
    ) => Promise<unknown>;
    session: { save: () => string };
  };

  await ensureConnected(typedClient);

  try {
    if (params.password?.trim()) {
      await typedClient.signInWithPassword(
        { apiId: pendingAuth.apiId, apiHash: pendingAuth.apiHash },
        {
          password: async () => params.password || "",
          onError: (err: Error) => console.error("MTProto password error:", err),
        }
      );
    } else {
      if (!params.phoneCode?.trim()) {
        throw new Error("Telegram login code required");
      }

      await typedClient.invoke(
        new Api.auth.SignIn({
          phoneNumber: pendingAuth.phoneNumber,
          phoneCodeHash: pendingAuth.phoneCodeHash,
          phoneCode: params.phoneCode.trim(),
        })
      );
    }

    const sessionString = typedClient.session.save();
    pendingAuthByOwner.delete(ownerId);
    setClient(typedClient, ownerId);
    return { sessionString, apiId: pendingAuth.apiId, apiHash: pendingAuth.apiHash };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("SESSION_PASSWORD_NEEDED")) {
      throw new Error("TWO_FACTOR_PASSWORD_REQUIRED");
    }
    throw err;
  }
}

export async function fetchChannelMembers(
  tgClient: Record<string, unknown>,
  channelUsername: string,
  options: {
    limit?: number;
    searchQuery?: string;
  } = {}
): Promise<RawMember[]> {
  const members: RawMember[] = [];
  const limit = options.limit || 10000;
  let offset = 0;
  const batchSize = 100;

  const client = tgClient as {
    connected?: boolean;
    connect?: () => Promise<void>;
    getEntity: (input: string) => Promise<unknown>;
    invoke: (query: unknown) => Promise<unknown>;
  };

  try {
    await ensureConnected(client);
    const entity = await resolveChannelEntity(client, channelUsername);

    while (members.length < limit) {
      // Dynamic import to avoid type issues at compile time
      const { Api } = await import("teleproto");

      const result = await client.invoke(
        new Api.channels.GetParticipants({
          channel: entity as never,
          filter: new Api.ChannelParticipantsSearch({ q: options.searchQuery || "" }) as never,
          offset,
          limit: batchSize,
          hash: 0 as never,
        })
      );

      const resultObj = result as { users?: Array<Record<string, unknown>> };
      if (!resultObj?.users || resultObj.users.length === 0) break;

      for (const userData of resultObj.users) {
        const member = toRawMember(userData);
        if (!member) continue;

        members.push(member);
        if (members.length >= limit) break;
      }

      offset += resultObj.users.length;
    }
  } catch (err: unknown) {
    const error = err as { message?: string };
    throw new Error(`Failed to fetch members: ${error.message || "Unknown error"}`);
  }

  return members;
}

export async function fetchVisibleMembersFromHistory(
  tgClient: Record<string, unknown>,
  channelUsername: string,
  options: {
    limit?: number;
  } = {}
): Promise<RawMember[]> {
  const membersById = new Map<number, RawMember>();
  const limit = options.limit || 1000;
  let offsetId = 0;
  const batchSize = Math.min(100, limit);

  const client = tgClient as {
    connected?: boolean;
    connect?: () => Promise<void>;
    getEntity: (input: string) => Promise<unknown>;
    invoke: (query: unknown) => Promise<unknown>;
  };

  try {
    await ensureConnected(client);
    const entity = await resolveChannelEntity(client, channelUsername);
    const { Api } = await import("teleproto");

    while (membersById.size < limit) {
      const result = await client.invoke(
        new Api.messages.GetHistory({
          peer: entity as never,
          offsetId,
          offsetDate: 0,
          addOffset: 0,
          limit: batchSize,
          maxId: 0,
          minId: 0,
          hash: 0 as never,
        })
      );

      const resultObj = result as {
        users?: Array<Record<string, unknown>>;
        messages?: Array<Record<string, unknown>>;
      };

      for (const userData of resultObj.users || []) {
        const member = toRawMember(userData);
        if (member && !membersById.has(member.id)) {
          membersById.set(member.id, member);
        }
        if (membersById.size >= limit) break;
      }

      const messages = resultObj.messages || [];
      if (messages.length === 0) break;

      const lastMessageId = getNumber(messages[messages.length - 1], "id", "id");
      if (!lastMessageId || lastMessageId === offsetId) break;
      offsetId = lastMessageId;
    }
  } catch (err: unknown) {
    const error = err as { message?: string };
    throw new Error(`Failed to fetch visible members from history: ${error.message || "Unknown error"}`);
  }

  return Array.from(membersById.values());
}

export async function analyzeChannelRecentMessages(
  tgClient: Record<string, unknown>,
  channelUsername: string,
  options: {
    limit?: number;
  } = {}
): Promise<RecentChannelAnalysis> {
  const limit = Math.min(100, Math.max(1, options.limit || 100));
  const client = tgClient as {
    connected?: boolean;
    connect?: () => Promise<void>;
    getEntity: (input: string) => Promise<unknown>;
    invoke: (query: unknown) => Promise<unknown>;
  };

  try {
    await ensureConnected(client);
    const entity = await resolveChannelEntity(client, channelUsername);
    const { Api } = await import("teleproto");
    const result = await client.invoke(
      new Api.messages.GetHistory({
        peer: entity as never,
        offsetId: 0,
        offsetDate: 0,
        addOffset: 0,
        limit,
        maxId: 0,
        minId: 0,
        hash: 0 as never,
      })
    );
    const resultObj = result as { messages?: Array<Record<string, unknown>> };
    const messages = resultObj.messages || [];
    const solanaContracts = new Set<string>();
    const evmContracts = new Set<string>();
    let signalMessages = 0;
    let solanaMessages = 0;
    let memecoinMessages = 0;
    let callMessages = 0;
    let contractMessages = 0;
    let pumpfunMessages = 0;

    for (const message of messages) {
      const text = String(message.message || "");
      const signals = analyzeMessageText(text);
      if (signals.signal) signalMessages += 1;
      if (signals.solana) solanaMessages += 1;
      if (signals.memecoin) memecoinMessages += 1;
      if (signals.call) callMessages += 1;
      if (signals.contract) contractMessages += 1;
      if (signals.pumpfun) pumpfunMessages += 1;
      signals.solanaContracts.forEach((address) => solanaContracts.add(address));
      signals.evmContracts.forEach((address) => evmContracts.add(address));
    }

    const base = {
      channel: channelUsername,
      messagesAnalyzed: messages.length,
      signalMessages,
      solanaMessages,
      memecoinMessages,
      callMessages,
      contractMessages,
      pumpfunMessages,
      solanaContracts: Array.from(solanaContracts),
      evmContracts: Array.from(evmContracts),
    };
    return { ...base, ...scoreRecentAnalysis(base) };
  } catch (err: unknown) {
    const error = err as { message?: string };
    throw new Error(`Failed to analyze recent messages: ${error.message || "Unknown error"}`);
  }
}

/**
 * Low-level MTProto transport only. No TGInvite API route exposes this function:
 * a server-owned recipient consent ledger and durable job must be built first.
 * Do not use it for unsolicited bulk invitations.
 */
export async function inviteUsers(
  tgClient: Record<string, unknown>,
  channelUsername: string,
  users: { id: number; accessHash: string }[]
): Promise<{
  invited: number;
  failed: number;
  unknown: number;
  unattempted: number;
  errors: string[];
}> {
  let invited = 0;
  let failed = 0;
  let unknown = 0;
  let attempted = 0;
  const errors: string[] = [];
  // Never hand rounded, non-positive or duplicate JavaScript IDs to Telegram.
  if (users.some((u) => !Number.isSafeInteger(u.id) || u.id < 1) ||
      new Set(users.map((u) => u.id)).size !== users.length) {
    return {
      invited: 0, failed: 0, unknown: 0, unattempted: users.length,
      errors: ["Invalid or duplicate Telegram recipient IDs"],
    };
  }
  const client = tgClient as {
    connected?: boolean;
    connect?: () => Promise<void>;
    getEntity: (input: string) => Promise<unknown>;
    invoke: (query: unknown) => Promise<unknown>;
  };

  try {
    await ensureConnected(client);
    const entity = await resolveChannelEntity(client, channelUsername);
    const { Api } = await import("teleproto");

    for (let i = 0; i < users.length; i += 10) {
      const batch = users.slice(i, i + 10);
      const inputUsers = batch.map((u) => new Api.InputUser({
        userId: u.id as never, accessHash: u.accessHash as never,
      }));
      try {
        attempted += batch.length;
        const response = await client.invoke(new Api.channels.InviteToChannel({
          channel: entity as never,
          users: inputUsers as never,
        }));
        const result = reconcileInviteToChannelResult(batch.map((u) => u.id), response);
        invited += result.invited;
        failed += result.declined;
        unknown += result.unknown;
        if (result.unknown > 0) {
          errors.push("Telegram invite response could not be verified; halted.");
          break;
        }
      } catch (err: unknown) {
        unknown += batch.length;
        const reason = err instanceof Error ? err.message : "Telegram invite error";
        errors.push(reason);
        // Especially on FLOOD_WAIT, never sleep and retry automatically:
        // the outcome might be uncertain and Telegram limits must be respected.
        break;
      }
    }
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : "Channel lookup failed";
    errors.push(reason);
  }

  return {
    invited, failed, unknown,
    unattempted: Math.max(0, users.length - attempted),
    errors,
  };
}

/**
 * One consent-gated direct invitation. Only the server route may call this,
 * after the backend has atomically reserved an authenticated /join request.
 * Neither access hashes nor Telegram entities are sent to the browser.
 *
 * The destination must match the exact Telegram chat verified by the opt-in
 * webhook. The caller cannot substitute a different channel's username.
 */
export async function inviteOneConsentingUser(
  tgClient: Record<string, unknown>,
  input: {
    destinationChatId: string;
    targetChannel: string;
    recipientId: number;
    sourceChannel?: string;
  },
): Promise<"invited" | "declined" | "unknown"> {
  if (!/^-100[1-9][0-9]{4,16}$/.test(input.destinationChatId) ||
      !Number.isSafeInteger(input.recipientId) || input.recipientId <= 0) {
    return "unknown";
  }
  const client = tgClient as {
    connected?: boolean;
    connect?: () => Promise<void>;
    getEntity: (id: string) => Promise<unknown>;
    getInputEntity?: (id: number) => Promise<unknown>;
    invoke: (query: unknown) => Promise<unknown>;
  };
  try {
    await ensureConnected(client);
    const channel = await resolveChannelEntity(client, input.targetChannel);
    const channelId = (channel as { id?: unknown }).id;
    if (!channelId || !/^[1-9][0-9]{4,16}$/.test(String(channelId)) ||
        `-100${String(channelId)}` !== input.destinationChatId) {
      return "unknown";
    }
    const { Api } = await import("teleproto");
    let accessHash: string | null = null;
    // A client cache entry from the authenticated account may already have
    // a valid InputPeerUser. It is not sourced from browser-supplied metadata.
    if (client.getInputEntity) {
      try {
        const entity = await client.getInputEntity(input.recipientId);
        const peer = entity as { userId?: unknown; accessHash?: unknown };
        if (String(peer.userId) === String(input.recipientId) &&
            /^-?[0-9]{1,20}$/.test(String(peer.accessHash ?? ""))) {
          accessHash = String(peer.accessHash);
        }
      } catch {
        // Fall back to a small bounded source-channel read below.
      }
    }
    if (!accessHash && input.sourceChannel) {
      const source = await resolveChannelEntity(client, input.sourceChannel);
      let offset = 0;
      while (!accessHash && offset < 500) {
        const result = await client.invoke(new Api.channels.GetParticipants({
          channel: source as never,
          filter: new Api.ChannelParticipantsSearch({ q: "" }) as never,
          offset,
          limit: Math.min(100, 500 - offset),
          hash: 0 as never,
        }));
        const users = (result as { users?: Array<Record<string, unknown>> }).users;
        if (!Array.isArray(users) || users.length === 0) break;
        for (const user of users) {
          if (String(user.id) !== String(input.recipientId)) continue;
          const hash = String(user.accessHash ?? user.access_hash ?? "");
          if (/^-?[0-9]{1,20}$/.test(hash)) accessHash = hash;
          break;
        }
        offset += users.length;
      }
    }
    if (!accessHash) return "unknown";
    const response = await client.invoke(new Api.channels.InviteToChannel({
      channel: channel as never,
      users: [new Api.InputUser({
        userId: input.recipientId as never,
        accessHash: accessHash as never,
      })] as never,
    }));
    const result = reconcileInviteToChannelResult([input.recipientId], response);
    if (result.invited === 1 && result.declined === 0 && result.unknown === 0) {
      return "invited";
    }
    if (result.declined === 1 && result.unknown === 0) return "declined";
    // Unknown results are NEVER automatically retried.
    return "unknown";
  } catch {
    // Includes flood waits, missing access hashes, insufficient rights,
    // unknown Telegram responses and privacy restrictions. No retries.
    return "unknown";
  }
}

export function isConnected(ownerId: string): boolean {
  const client = clients.get(ownerId) as TelegramClientLike | undefined;
  return Boolean(client?.connected);
}

export async function isAuthorized(tgClient: Record<string, unknown>): Promise<boolean> {
  const typedClient = tgClient as TelegramClientLike;
  await ensureConnected(typedClient);
  if (typeof typedClient.checkAuthorization !== "function") return false;
  return typedClient.checkAuthorization();
}

export function getClient(ownerId: string): Record<string, unknown> | null {
  return clients.get(ownerId) ?? null;
}

export function setClient(c: Record<string, unknown>, ownerId: string): void {
  clients.set(ownerId, c);
}

export async function clearClient(ownerId: string): Promise<void> {
  const existingClient = clients.get(ownerId) as TelegramClientLike | undefined;
  clients.delete(ownerId);
  pendingAuthByOwner.delete(ownerId);
  if (existingClient && typeof existingClient.disconnect === "function") {
    try {
      await existingClient.disconnect();
    } catch {
      // Ignore disconnect cleanup errors.
    }
  }
}
