import Link from "next/link";
import { SiteHeaderNav } from "@/components/site-header-nav";

export function SiteHeader() {
  return (
    <header className="relative z-10 border-b border-border/60 bg-background/80">
      <div className="mx-auto flex max-w-6xl min-w-0 items-center justify-between gap-4 px-4 py-4">
        <Link href="/" className="truncate text-sm font-semibold tracking-tight text-foreground">
          DeepCheck AI
        </Link>
        <SiteHeaderNav />
      </div>
    </header>
  );
}
