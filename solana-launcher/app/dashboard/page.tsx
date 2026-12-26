"use client";

import Link from "next/link";
import { ArrowUpRight, BarChart3, Rocket, Settings, UserRound } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useSession } from "@/components/providers/SessionProvider";

export default function DashboardPage() {
  const { session, refresh } = useSession();
  const { t } = useI18n();

  if (session.status !== "authenticated") {
    return (
      <section data-tag="page.dashboard" className="glass my-6 space-y-4 rounded-2xl border border-bg-border p-6">
        <h1 className="text-2xl font-bold">{t("dashboard.title")}</h1>
        <p role="status">{t(`session.${session.status}`)}</p>
        {session.status === "anonymous" && (
          <Link href="/login" className="text-neon-green">{t("session.signIn")}</Link>
        )}
        {session.status === "unavailable" && (
          <button type="button" onClick={refresh} className="text-neon-green">{t("session.retry")}</button>
        )}
      </section>
    );
  }

  const actions = [
    { href: "/token-launch/new", title: t("dashboard.startNewBundle"), copy: t("dashboard.action.startBundle"), icon: Rocket },
    { href: "/trade/analysis", title: t("dashboard.analyzeToken"), copy: t("dashboard.action.analyzeToken"), icon: BarChart3 },
    { href: "/settings", title: t("dashboard.tuneWorkspace"), copy: t("dashboard.action.tuneWorkspace"), icon: Settings },
  ];

  return (
    <div data-tag="page.dashboard" data-analytics-state="unavailable" className="mx-auto w-full max-w-[1440px] space-y-6 py-6">
      <section className="rounded-3xl border border-white/10 bg-[radial-gradient(circle_at_top_left,rgba(20,241,149,0.18),transparent_34%),radial-gradient(circle_at_top_right,rgba(153,69,255,0.18),transparent_32%),rgba(8,10,18,0.78)] p-6 md:p-8">
        <div className="flex items-center gap-2 text-sm font-semibold text-neon-green">
          <UserRound className="h-4 w-4 shrink-0" />
          <bdi className="break-all">{session.username}</bdi>
        </div>
        <h1 className="mt-4 text-3xl font-bold tracking-tight text-white md:text-5xl">{t("dashboard.title")}</h1>
        <div className="mt-6 flex flex-wrap gap-3 text-sm font-semibold">
          <Link href="/token-launch" className="rounded-xl bg-neon-green px-4 py-3 text-black">{t("dashboard.openLaunch")}</Link>
          <Link href="/trade/history" className="rounded-xl border border-white/20 px-4 py-3 text-white">{t("nav.tradeHistory")}</Link>
        </div>
      </section>
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {actions.map(({ href, title, copy, icon: Icon }) => (
          <Link key={href} href={href} className="group glass rounded-2xl border border-bg-border p-5 transition hover:border-neon-green/40">
            <div className="flex items-center justify-between">
              <Icon className="h-5 w-5 text-neon-green" />
              <ArrowUpRight className="h-4 w-4 text-white/50 group-hover:text-neon-green" />
            </div>
            <h2 className="mt-4 text-base font-bold text-content">{title}</h2>
            <p className="mt-1 text-sm text-content-soft">{copy}</p>
          </Link>
        ))}
      </section>
      <p role="status" className="rounded-2xl border border-amber-300/25 bg-amber-300/5 p-4 text-sm text-content-soft">
        {t("dashboard.metricsUnavailableCopy")}
      </p>
    </div>
  );
}
