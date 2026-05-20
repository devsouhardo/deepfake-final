"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { youtubeUrlSchema } from "@/lib/validations";
import * as z from "zod";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { Lock, Zap, CheckCircle } from "lucide-react";

interface HeroScannerProps {
  onAnalyze: (url: string) => void;
  isLoading: boolean;
}

export function HeroScanner({ onAnalyze, isLoading }: HeroScannerProps) {
  const form = useForm<z.infer<typeof youtubeUrlSchema>>({
    resolver: zodResolver(youtubeUrlSchema),
    defaultValues: {
      url: "",
    },
  });

  const onSubmit = (data: z.infer<typeof youtubeUrlSchema>) => {
    onAnalyze(data.url);
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-20 text-center">
      <h1 className="mb-6 text-4xl font-extrabold tracking-tight text-foreground md:text-5xl">
        Detect deepfake videos <br className="hidden md:block" /> before you trust them.
      </h1>
      <p className="mx-auto mb-10 max-w-xl text-lg text-muted-foreground">
        Paste a YouTube link and get a clear AI-assisted verdict: Real, Deepfake, or Not Sure.
      </p>

      <form onSubmit={form.handleSubmit(onSubmit)} className="relative mb-8 space-y-4">
        <div className="relative flex flex-col gap-4 md:flex-row">
          <div className="relative flex-1">
            <Input
              {...form.register("url")}
              placeholder="Paste YouTube video link here..."
              className="h-14 w-full rounded-full border-border bg-card px-6 text-lg text-foreground placeholder:text-muted-foreground focus-visible:ring-primary"
              disabled={isLoading}
            />
            {form.formState.errors.url ? (
              <p className="absolute -bottom-6 left-6 text-sm text-destructive">
                {form.formState.errors.url.message}
              </p>
            ) : null}
          </div>
          <Button
            type="submit"
            className="h-14 rounded-full px-8 text-lg font-semibold shadow-[0_0_20px_oklch(0.74_0.12_180/0.35)]"
            disabled={isLoading}
          >
            {isLoading ? "Analyzing…" : "Analyze Video"}
          </Button>
        </div>
      </form>

      <div className="flex flex-wrap justify-center gap-6 text-sm font-medium text-muted-foreground">
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4 text-primary" />
          <span>Secure analysis</span>
        </div>
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-primary" />
          <span>Fast verdict</span>
        </div>
        <div className="flex items-center gap-2">
          <CheckCircle className="h-4 w-4 text-primary" />
          <span>No account needed</span>
        </div>
      </div>
    </div>
  );
}
