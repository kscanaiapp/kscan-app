// StyleChat Handoff Context — frontend-only ephemeral bridge.
//
// Rules:
// - In-memory only. No AsyncStorage, no Supabase, no backend calls.
// - Cleared when consumed or when a new handoff replaces it.
// - Do not pass large image data or base64 through here; imageUri is a local URI reference only.
// - Do not store PII, facial data, or biometrics.

import type {
  EliseVisualCollectionInput,
  EliseVisualContextInput,
} from '../../types/eliseVisualContext';

// 'commerce' (VTO 2.1): a product anchor built by eliseProductStylingHandoff.ts,
// bound to one actor and one conversation. It never travels through this
// module's global slot.
export type StyleChatHandoffSource = 'camera' | 'upload' | 'text-scan' | 'commerce';

export type StyleChatHandoffContext = {
  source: StyleChatHandoffSource;
  imageUri?: string | null;
  query?: string | null;
  textScanId?: string | null;
  category?: string | null;
  color?: string | null;
  silhouette?: string | null;
  material?: string | null;
  descriptors?: string[];
  analysisText?: string | null;
  createdAt?: string;
  /** Structured visual context for Elise. Client-local preview URIs must never be included here. */
  visualContext?: EliseVisualContextInput | null;
  /** Bounded ordered collection for multi-reference reasoning. */
  visualCollection?: EliseVisualCollectionInput | null;
  /**
   * Canonical V2 identity from the Scanner result that produced this handoff
   * (Phase 2B.3).
   *
   * Present only when Scanner actually ran the V2 contract. Its purpose is REUSE:
   * Elise validates and forwards it instead of re-identifying a garment Scanner
   * already identified, so the handoff spends no second scan and the two surfaces
   * cannot report different identities for one photo.
   *
   * Client-local like `imageUri` — it is NOT part of the server-safe projection
   * `toServerSafeActiveContext` produces, and travels in the separate top-level
   * `fashionContextV2` request field instead.
   *
   * Typed loosely to keep this ephemeral bridge free of a contract dependency.
   * Every read path validates before use.
   */
  identificationV2?: unknown;
};

/** An unclaimed handoff goes stale after this long, like a pending scan conversation below. */
const HANDOFF_LIFETIME_MS = 120_000;

let currentHandoff: StyleChatHandoffContext | null = null;
let handoffExpiresAt = 0;

/**
 * Set a one-time handoff context for StyleChat.
 * Replaces any previous context (single active context for V1).
 */
export function setStyleChatHandoffContext(context: StyleChatHandoffContext): void {
  currentHandoff = context;
  handoffExpiresAt = Date.now() + HANDOFF_LIFETIME_MS;
}

/**
 * Get the current handoff context, if any.
 */
export function getStyleChatHandoffContext(): StyleChatHandoffContext | null {
  if (currentHandoff && Date.now() >= handoffExpiresAt) currentHandoff = null;
  return currentHandoff;
}

/**
 * Clear the current handoff context immediately.
 */
export function clearStyleChatHandoffContext(): void {
  currentHandoff = null;
  pendingScan = null;
}

// The Scan details action is separate from the legacy global slot and text-only Studio seed.
let pendingScan: {ticket:object; actor:string; expires:number; session?:string;
  context:StyleChatHandoffContext; text:string} | null = null;
export function prepareScanConversation(input:{actor:string; context:StyleChatHandoffContext; text:string}) {
  if (!input.actor || !input.text) return false;
  currentHandoff = null;
  pendingScan = {...input, ticket:{}, text:input.text.slice(0,500), expires:Date.now()+HANDOFF_LIFETIME_MS};
  return true;
}
export function scanConversationTicket(actor:string) {
  return pendingScan && actor===pendingScan.actor && !pendingScan.session && Date.now()<pendingScan.expires ? pendingScan.ticket : null;
}
export function bindScanConversation(actor:string,ticket:object,session:string) {
  if(pendingScan && session && ticket===scanConversationTicket(actor))pendingScan.session=session;
}
export function claimScanConversation(actor:string,session:string) {
  if(!session || !pendingScan || actor!==pendingScan.actor || session!==pendingScan.session || Date.now()>=pendingScan.expires)return null;
  const {context,text}=pendingScan;
  pendingScan=null;
  return {context,text};
}
