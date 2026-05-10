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
    <div className="max-w-2xl mx-auto w-full text-center py-20 px-4">
      <h1 className="text-4xl md:text-5xl font-extrabold text-white mb-6 tracking-tight">
        Detect deepfake videos <br className="hidden md:block"/> before you trust them.
      </h1>
      <p className="text-lg text-slate-400 mb-10 max-w-xl mx-auto">
        Paste a YouTube link and get a clear AI-assisted verdict: Real, Deepfake, or Not Sure.
      </p>

      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4 mb-8">
        <div className="flex flex-col md:flex-row gap-4 relative">
          <div className="flex-1 relative">
            <Input
              {...form.register("url")}
              placeholder="Paste YouTube video link here..."
              className="h-14 px-6 rounded-full bg-slate-900/50 border-slate-700 text-white placeholder:text-slate-500 focus-visible:ring-[#07c7aa] text-lg w-full"
              disabled={isLoading}
            />
            {form.formState.errors.url && (
              <p className="text-rose-500 text-sm absolute -bottom-6 left-6">
                {form.formState.errors.url.message}
              </p>
            )}
          </div>
          <Button
            type="submit"
            className="h-14 px-8 rounded-full bg-[#07c7aa] hover:bg-[#07c7aa]/90 text-white text-lg font-semibold transition-all duration-300 shadow-[0_0_20px_rgba(7,199,170,0.4)] hover:shadow-[0_0_30px_rgba(7,199,170,0.6)]"
            disabled={isLoading}
          >
            {isLoading ? "Analyzing..." : "Analyze Video"}
          </Button>
        </div>
      </form>

      <div className="flex flex-wrap justify-center gap-6 text-sm text-slate-400 font-medium">
        <div className="flex items-center gap-2">
          <Lock className="w-4 h-4 text-[#07c7aa]" />
          <span>Secure analysis</span>
        </div>
        <div className="flex items-center gap-2">
          <Zap className="w-4 h-4 text-[#07c7aa]" />
          <span>Fast verdict</span>
        </div>
        <div className="flex items-center gap-2">
          <CheckCircle className="w-4 h-4 text-[#07c7aa]" />
          <span>No account needed</span>
        </div>
      </div>
    </div>
  );
}
