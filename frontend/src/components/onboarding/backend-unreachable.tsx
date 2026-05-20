"use client";

import { Button } from "@/components/ui/button";
import { backendUnreachableMessage } from "@/lib/backend-api";

export function BackendUnreachable({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-4">
      <p className="text-sm text-foreground">{backendUnreachableMessage()}</p>
      {onRetry ? (
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}
