import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "./globals.css";
import "./adaptive-theme.css";
import "./chart-theme.css";
import "./responsive.css";
import "./landing-responsive.css";
import AppShell from "@/components/AppShell";
import AppProviders from "@/components/providers/AppProviders";
import { isRtlLocale, LOCALE_COOKIE_NAME, resolveSupportedLocale } from "@/lib/i18n/locales";

export const metadata: Metadata = {
  title: "POTAPoff - Solana Launch Platform",
  description: "Futuristic Solana token launch and trading dashboard",
  // The app provides its own locale selector. Prevent automatic browser extensions
  // from rewriting React-owned text nodes before or after hydration.
  other: { google: "notranslate" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const initialLocale = resolveSupportedLocale(cookieStore.get(LOCALE_COOKIE_NAME)?.value);

  return (
    <html lang={initialLocale} dir={isRtlLocale(initialLocale) ? "rtl" : "ltr"} translate="no" className="notranslate" data-theme="dark">
      <body translate="no" className="min-h-screen bg-bg text-content grid-bg antialiased notranslate">
        <AppProviders initialLocale={initialLocale}>
          <AppShell>{children}</AppShell>
        </AppProviders>
      </body>
    </html>
  );
}
