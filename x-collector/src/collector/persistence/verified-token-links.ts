import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { addresses, validMint } from "../../../lib/archive/model";
import { xIntelligenceOutboxEnabled } from "./intelligence-outbox";

const TOKEN_PROGRAMS=new Set([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
]);

export function xVerifiedTokenLinksEnabled(env:NodeJS.ProcessEnv=process.env):boolean {
  return xIntelligenceOutboxEnabled(env) &&
    env.X_INTELLIGENCE_TOKEN_LINKS_ENABLED==="true";
}

/**
 * No X source presently owns an on-chain-verified mint proof. This builder is
 * NOT called automatically by the tweet collector or token linker: the native
 * address registry only proves a textual match, not an initialized SPL mint.
 * Use only when an explicit verified RPC account proof is provided by a
 * separate approved integration. Never pass wallet/token-account addresses.
 */
export function buildVerifiedXTweetTokenLinkOutboxEvent(input:{
  tweetId:string; authorId:string; text:string; mint:string;
  observedAt:Date; postedAt:Date|null;
  mintVerification:{
    tokenProgram:string; provider:"alchemy-solana-rpc"; checkedAt:Date;
  };
}) {
  if(!/^[1-9][0-9]{0,24}$/.test(input.tweetId) ||
     !/^[1-9][0-9]{0,24}$/.test(input.authorId) ||
     !validMint(input.mint) ||
     !addresses(input.text).includes(input.mint) ||
     !TOKEN_PROGRAMS.has(input.mintVerification?.tokenProgram) ||
     input.mintVerification.provider!=="alchemy-solana-rpc") {
    throw new TypeError("Verified X token evidence required");
  }
  const observedAt=input.observedAt.toISOString();
  const checkedAt=input.mintVerification.checkedAt.toISOString();
  if(checkedAt>observedAt)throw new TypeError("Mint verification is in the future");
  const occurredAt=input.postedAt?.toISOString()??observedAt;
  const sourceRevisionSha256=createHash("sha256").update(JSON.stringify([
    input.text,occurredAt,
  ])).digest("hex");
  const evidenceRef={
    sourceKind:"x_tweet",sourceId:`x:tweet:${input.tweetId}`,
    observedAt,occurredAt,parserVersion:"x-mint-verifier-v1",
  };
  const entityRefs=[
    {kind:"author",canonicalId:`x:${input.authorId}`,firstSeenAt:observedAt,lastSeenAt:observedAt},
    {kind:"token",canonicalId:`solana:${input.mint}`,firstSeenAt:observedAt,lastSeenAt:observedAt},
  ];
  const verificationMinute=Math.floor(input.mintVerification.checkedAt.getTime()/60_000);
  const eventKey=`x:tokenlink:${evidenceRef.sourceId}:${input.mint}:${sourceRevisionSha256}:minute:${verificationMinute}`;
  return {
    sourceSystem:"x",eventKind:"token_link_verified",
    eventKey,schemaVersion:"token-link-v1",
    payload:{
      registryEvent:{
        sourceSystem:"x",eventKind:"token_link_verified",eventKey,
        schemaVersion:"token-link-v1",entityRefs,evidenceRef,
      },
      tokenLink:{
        status:"verified",canonicalTokenId:`solana:${input.mint}`,
        basis:"literal_mint_address",sourceRevisionSha256,
        mintVerification:{
          chainId:"solana-mainnet",method:"spl_mint_account",
          tokenProgram:input.mintVerification.tokenProgram,
          provider:input.mintVerification.provider,checkedAt,
        },
      },
    },
  };
}

/**
 * The caller must be in the SAME PG transaction as its verified proof.
 * No automatic RPC requests, browser actions or source migrations occur here.
 */
export async function emitXVerifiedTokenLinkOutbox(
  tx:PoolClient,input:Parameters<typeof buildVerifiedXTweetTokenLinkOutboxEvent>[0],
):Promise<boolean> {
  if(!xVerifiedTokenLinksEnabled())return false;
  const event=buildVerifiedXTweetTokenLinkOutboxEvent(input);
  await tx.query(`INSERT INTO outbox_events
    (source_system,event_kind,event_key,schema_version,payload,created_at)
    VALUES($1,$2,$3,$4,$5::jsonb,clock_timestamp())
    ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`,[
    event.sourceSystem,event.eventKind,event.eventKey,event.schemaVersion,JSON.stringify(event.payload),
  ]);
  return true;
}

/** Immutable source-wide invalidation: editing X text revokes EVERY verified
 * mint claim for the old tweet revision. Does not delete historical evidence. */
export function buildXTokenLinksInvalidatedOutboxEvent(input:{
  tweetId:string;authorId:string;reason:"edited";
  sourceRevisionSha256:string;observedAt:Date;postedAt:Date|null;
}){
  if(!/^[1-9][0-9]{0,24}$/.test(input.tweetId)||
     !/^[1-9][0-9]{0,24}$/.test(input.authorId)||
     input.reason!=="edited"||
     !/^[a-f0-9]{64}$/.test(input.sourceRevisionSha256)) {
    throw new TypeError("Invalid X token link invalidation");
  }
  const observedAt=input.observedAt.toISOString();
  const occurredAt=input.postedAt?.toISOString()??observedAt;
  const sourceId=`x:tweet:${input.tweetId}`;
  const eventKey=`x:tokenlinks:invalidate:${sourceId}:edited:${input.sourceRevisionSha256}:${input.observedAt.getTime()}`;
  return {
    sourceSystem:"x",eventKind:"token_links_invalidated",eventKey,
    schemaVersion:"token-link-v1",
    payload:{
      registryEvent:{
        sourceSystem:"x",eventKind:"token_links_invalidated",
        eventKey,schemaVersion:"token-link-v1",
        entityRefs:[{
          kind:"author",canonicalId:`x:${input.authorId}`,
          firstSeenAt:observedAt,lastSeenAt:observedAt,
        }],
        evidenceRef:{sourceKind:"x_tweet",sourceId,observedAt,occurredAt,
          parserVersion:"x-mint-verifier-v1"},
      },
      tokenLinksInvalidation:{status:"invalidated",reason:"edited",
        sourceRevisionSha256:input.sourceRevisionSha256},
    },
  };
}

/** Must be called inside the native tweet upsert transaction, after taking
 * the row lock and proving the persisted text changed. */
export async function emitXTokenLinksInvalidation(
  tx:PoolClient,input:Parameters<typeof buildXTokenLinksInvalidatedOutboxEvent>[0],
):Promise<boolean>{
  // Retractions must continue whenever the source Outbox is active, even if
  // NEW mint verification has been disabled. Otherwise an old live link survives edits.
  if(!xIntelligenceOutboxEnabled())return false;
  const event=buildXTokenLinksInvalidatedOutboxEvent(input);
  await tx.query(`INSERT INTO outbox_events
    (source_system,event_kind,event_key,schema_version,payload,created_at)
    VALUES($1,$2,$3,$4,$5::jsonb,clock_timestamp())
    ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`,[
    event.sourceSystem,event.eventKind,event.eventKey,event.schemaVersion,
    JSON.stringify(event.payload),
  ]);
  return true;
}


/**
 * Match the source-of-truth UPSERT semantics before deciding whether a
 * verified tweet -> mint link must be revoked. The collector stores new
 * text unconditionally but COALESCEs missing authorId / postedAt with the
 * previous values. A changed author or post timestamp changes the evidence
 * revision even when the text is identical. Metric-only updates do not.
 *
 * Caller must hold the same tweet row lock as the source write and must
 * check that the UPSERT actually persisted (not an older observation).
 */
export function effectiveXTokenSourceRevision(
  previous:{text:string|null;author_id:string|null;posted_at:string|number|null},
  next:{text:string;authorId?:string|null;postedAt:number|null},
):{changed:boolean;authorId:string|null;postedAt:number|null}{
  const authorId=next.authorId??previous.author_id;
  const rawPostedAt=next.postedAt??previous.posted_at;
  const postedAt=rawPostedAt===null?null:Number(rawPostedAt);
  if(postedAt!==null &&
     (!Number.isSafeInteger(postedAt)||postedAt<0||!Number.isFinite(new Date(postedAt).getTime()))){
    throw new TypeError("Invalid X source publication clock");
  }
  const changed=previous.text!==next.text||
    previous.author_id!==authorId||
    (previous.posted_at===null?null:String(previous.posted_at))!==
      (postedAt===null?null:String(postedAt));
  return {changed,authorId,postedAt};
}
