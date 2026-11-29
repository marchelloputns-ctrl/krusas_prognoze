import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Krusas risks Latvijā",
  description: "GFS prognoze, OPERA radara novērojumi un krusas riska pētījuma modelis.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="lv">
      <body className="antialiased">{children}</body>
    </html>
  );
}
