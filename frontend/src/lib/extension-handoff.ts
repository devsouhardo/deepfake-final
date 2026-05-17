import type { Session } from "@supabase/supabase-js";

export function isExtensionOnboardingSource(
  searchParams: URLSearchParams
): boolean {
  return searchParams.get("source") === "extension";
}

export function sendSessionToExtension(session: Session): void {
  const extensionId = process.env.NEXT_PUBLIC_EXTENSION_ID?.trim();
  if (!extensionId || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return;
  }

  chrome.runtime.sendMessage(
    extensionId,
    { type: "SUPABASE_SESSION", session },
    () => {
      const err = chrome.runtime.lastError;
      if (err) {
        console.warn("[onboarding] extension handoff:", err.message);
      }
    }
  );
}
