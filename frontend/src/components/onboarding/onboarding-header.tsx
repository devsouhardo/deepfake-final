import Link from "next/link";
import { ExtensionStoreLink } from "@/components/onboarding/extension-store-link";

export function OnboardingHeader() {
  return (
    <header className="border-b border-border bg-background/90">
      <div className="mx-auto flex max-w-lg min-w-0 items-center justify-between gap-4 px-4 py-4">
        <Link href="/" className="truncate text-sm font-semibold tracking-tight text-foreground">
          DeepCheck AI
        </Link>
        <div className="flex shrink-0 items-center gap-3">
          <ExtensionStoreLink />
          <span className="text-xs text-muted-foreground">Account setup</span>
        </div>
      </div>
    </header>
  );
}
