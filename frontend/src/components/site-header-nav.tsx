"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExtensionStoreLink } from "@/components/onboarding/extension-store-link";
import { createClient } from "@/lib/supabase/client";

export function SiteHeaderNav() {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    void supabase.auth.getSession().then(({ data }) => {
      setSignedIn(Boolean(data.session));
    });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSignedIn(Boolean(session));
    });
    return () => subscription.unsubscribe();
  }, []);

  return (
    <nav className="flex shrink-0 items-center gap-4 text-sm">
      <ExtensionStoreLink />
      {signedIn ? (
        <Link href="/account" className="font-medium text-primary hover:underline">
          Account
        </Link>
      ) : (
        <Link href="/onboarding" className="font-medium text-primary hover:underline">
          Sign in
        </Link>
      )}
    </nav>
  );
}
