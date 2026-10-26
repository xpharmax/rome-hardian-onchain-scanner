
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: "RomeFlow Wallet Intelligence | Hadrian Activity Grader",
  description: "Grade verified Rome Hadrian wallet activity with transparent scoring, exact coverage, timelines, and contract interactions.",
  openGraph: {
    title: "RomeFlow Wallet Intelligence",
    description: "Verified Hadrian testnet activity, scored transparently.",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "RomeFlow Wallet Intelligence" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "RomeFlow Wallet Intelligence",
    description: "Verified Hadrian testnet activity, scored transparently.",
    images: ["/og.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
