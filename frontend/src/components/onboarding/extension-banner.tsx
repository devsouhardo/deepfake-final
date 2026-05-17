"use client";

import { useSearchParams } from "next/navigation";

const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID?.trim() ?? "";
export function ExtensionBanner() {
  const searchParams = useSearchParams();
  const fromExtension = searchParams.get("source") === "extension";

  if (!fromExtension) {
    return null;
  }

  return (
    <div className="border-b border-primary/20 bg-primary/10 px-4 py-3 text-center text-sm text-foreground">
      <p>
        Finish setup to use DeepCheck on YouTube.
        {!EXTENSION_ID ? (
          <span className="mt-1 block text-muted-foreground">
            Extension handoff is not configured (set NEXT_PUBLIC_EXTENSION_ID).
          </span>
        ) : null}
      </p>
    </div>
  );
}
