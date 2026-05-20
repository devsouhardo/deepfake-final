"use client";

import { motion } from "framer-motion";

export function AnimatedBackground() {
  return (
    <div className="fixed inset-0 -z-10 overflow-hidden bg-background">
      <div className="absolute inset-0 bg-[linear-gradient(to_right,oklch(0.32_0.02_250/0.25)_1px,transparent_1px),linear-gradient(to_bottom,oklch(0.32_0.02_250/0.25)_1px,transparent_1px)] bg-[size:14px_24px] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_0%,black_70%,transparent_100%)]" />

      <motion.div
        animate={{
          scale: [1, 1.2, 1],
          opacity: [0.25, 0.4, 0.25],
        }}
        transition={{
          duration: 8,
          repeat: Infinity,
          ease: [0.16, 1, 0.3, 1],
        }}
        className="absolute top-[-10%] left-[-10%] h-[40%] w-[40%] rounded-full bg-primary/20 blur-[120px] motion-reduce:animate-none"
      />

      <motion.div
        animate={{
          scale: [1, 1.4, 1],
          opacity: [0.15, 0.3, 0.15],
        }}
        transition={{
          duration: 10,
          repeat: Infinity,
          ease: [0.16, 1, 0.3, 1],
          delay: 2,
        }}
        className="absolute right-[-10%] bottom-[-10%] h-[50%] w-[50%] rounded-full bg-secondary blur-[120px] motion-reduce:animate-none"
      />
    </div>
  );
}
