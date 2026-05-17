import type { ReadonlyURLSearchParams } from "next/navigation";
import type { Session } from "@supabase/supabase-js";

const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID?.trim() ?? "";

export function isExtensionOnboardingSource(
  searchParams: ReadonlyURLSearchParams | URLSearchParams | null
): boolean {
  return searchParams?.get("source") === "extension";
}

export function postSessionToExtension(session: {
  access_token: string;
  refresh_token: string;
  expires_at?: number;
}) {
  if (!EXTENSION_ID || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return;
  }
  chrome.runtime.sendMessage(EXTENSION_ID, {
    type: "SUPABASE_SESSION",
    session,
  });
}

export function sendSessionToExtension(session: Session) {
  postSessionToExtension({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at ?? undefined,
  });
}

export function isExtensionHandoffConfigured(): boolean {
  return Boolean(EXTENSION_ID);
}
