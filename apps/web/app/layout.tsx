import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Oswald, Inter, Roboto_Condensed } from "next/font/google";
import Providers from "@/components/Providers";

const fontDisplay = Oswald({
  subsets: ["latin"],
  variable: "--font-display",
  weight: ["400", "500", "600", "700"],
});

// Oswald has no Greek letters. This one looks alike, and is only downloaded when Greek is shown.
const fontDisplayGreek = Roboto_Condensed({
  subsets: ["greek"],
  variable: "--font-display-greek",
  weight: "variable",
  preload: false,
  adjustFontFallback: false, // it comes first in the list, for Greek letters only
});

const fontUi = Inter({
  subsets: ["latin", "greek"],
  variable: "--font-ui",
  preload: false,
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://kouppi-web.vercel.app";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Android: the keyboard makes the page shorter instead of covering it.
  interactiveWidget: "resizes-content",
  themeColor: "#060612",
};

export const metadata: Metadata = {
  title: "KOUPPI",
  description: "Fast, casual Cypriot card game playable on web and mobile.",
  metadataBase: new URL(siteUrl),
  alternates: {
    canonical: "/",
  },
  appleWebApp: {
    capable: true,
    title: "KOUPPI",
    statusBarStyle: "black-translucent",
  },
  other: {
    "mobile-web-app-capable": "yes",
  },
  manifest: "/manifest.webmanifest",
  openGraph: {
    title: "KOUPPI",
    description: "Fast, casual Cypriot card game playable on web and mobile.",
    url: siteUrl,
    siteName: "KOUPPI",
    type: "website",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${fontDisplay.variable} ${fontDisplayGreek.variable} ${fontUi.variable}`}>
      <body className="font-ui antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
