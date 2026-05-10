import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DeepCheck AI | Deepfake Video Verification",
  description:
    "Detect deepfake videos before you trust them. Paste a YouTube link and get a clear AI-assisted verdict: Real, Deepfake, or Not Sure.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="bg-slate-950 text-slate-50 antialiased min-h-screen flex flex-col">
        {children}
      </body>
    </html>
  );
}
