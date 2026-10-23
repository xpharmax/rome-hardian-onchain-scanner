
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "RomeFlow | Rome Hadrian Explorer",
  description:
    "Explore blocks, transactions, and network activity on the Rome Hadrian testnet.",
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
