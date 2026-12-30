"use client";

import Link from "next/link";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowUpRight, BarChart3, Rocket, Settings, UserRound } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useSession } from "@/components/providers/SessionProvider";

const premiumEase = [0.22, 1, 0.36, 1] as const;

export default function DashboardPage() {
  const { session, refresh } = useSession();
  const { t } = useI18n();
  const reduceMotion = useReducedMotion();

  if (session.status !== "authenticated") {
    return (
      <motion.section
        data-tag="page.dashboard"
        className="glass my-6 space-y-4 rounded-2xl border border-bg-border p-6"
        initial={reduceMotion ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduceMotion ? 0 : 0.32, ease: premiumEase }}
      >
        <h1 className="text-2xl font-bold">{t("dashboard.title")}</h1>
        <p role="status">{t(`session.${session.status}`)}</p>
        {session.status === "anonymous" && (
          <Link href="/login" className="text-neon-green">{t("session.signIn")}</Link>
        )}
        {session.status === "unavailable" && (
          <button type="button" onClick={refresh} className="text-neon-green">{t("session.retry")}</button>
        )}
      </motion.section>
    );
  }

  const actions = [
    { href: "/token-launch/new", title: t("dashboard.startNewBundle"), copy: t("dashboard.action.startBundle"), icon: Rocket },
    { href: "/trade/analysis", title: t("dashboard.analyzeToken"), copy: t("dashboard.action.analyzeToken"), icon: BarChart3 },
    { href: "/settings", title: t("dashboard.tuneWorkspace"), copy: t("dashboard.action.tuneWorkspace"), icon: Settings },
  ];

  return (
    <div data-tag="page.dashboard" data-analytics-state="unavailable" className="mx-auto w-full max-w-[1440px] space-y-6 py-6">
      <motion.section
        className="relative isolate overflow-hidden rounded-3xl border border-white/10 bg-[radial-gradient(circle_at_top_left,rgba(20,241,149,0.18),transparent_34%),radial-gradient(circle_at_top_right,rgba(153,69,255,0.18),transparent_32%),rgba(8,10,18,0.78)] p-6 md:p-8"
        initial={reduceMotion ? false : { opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduceMotion ? 0 : 0.52, ease: premiumEase }}
      >
        <div className="pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(115deg,transparent_0%,rgba(255,255,255,0.035)_48%,transparent_72%)]" aria-hidden="true" />
        <motion.div
          className="flex items-center gap-2 text-sm font-semibold text-neon-green"
          initial={reduceMotion ? false : { opacity: 0, x: -6 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: reduceMotion ? 0 : 0.38, delay: reduceMotion ? 0 : 0.08, ease: premiumEase }}
        >
          <UserRound className="h-4 w-4 shrink-0" />
          <bdi className="break-all">{session.username}</bdi>
        </motion.div>
        <h1 className="mt-4 text-3xl font-bold tracking-tight text-white md:text-5xl">{t("dashboard.title")}</h1>
        <div className="mt-6 flex flex-wrap gap-3 text-sm font-semibold">
          <Link
            href="/token-launch"
            className="rounded-xl bg-neon-green px-4 py-3 text-black transition-[filter,box-shadow,transform] duration-200 hover:brightness-110 hover:shadow-[0_8px_28px_-10px_var(--theme-primary-glow)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--theme-ring)]"
          >
            {t("dashboard.openLaunch")}
          </Link>
          <Link
            href="/trade/history"
            className="rounded-xl border border-white/20 px-4 py-3 text-white transition-colors duration-200 hover:border-neon-green/40 hover:bg-white/[0.035] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--theme-ring)]"
          >
            {t("nav.tradeHistory")}
          </Link>
        </div>
      </motion.section>

      <section aria-label={t("dashboard.title")} className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {actions.map(({ href, title, copy, icon: Icon }, index) => (
          <motion.div
            key={href}
            initial={reduceMotion ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: reduceMotion ? 0 : 0.42,
              delay: reduceMotion ? 0 : 0.12 + index * 0.075,
              ease: premiumEase,
            }}
            whileHover={reduceMotion ? undefined : { y: -3, scale: 1.008 }}
            whileTap={reduceMotion ? undefined : { scale: 0.995 }}
          >
            <Link
              href={href}
              className="group glass block h-full rounded-2xl border border-bg-border p-5 transition-[border-color,background-color,box-shadow] duration-200 hover:border-neon-green/40 hover:shadow-[0_18px_42px_-28px_var(--theme-primary-glow)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--theme-ring)]"
            >
              <div className="flex items-center justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-neon-green/15 bg-neon-green/5 transition-colors duration-200 group-hover:bg-neon-green/10">
                  <Icon className="h-5 w-5 text-neon-green" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-white/50 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-neon-green" />
              </div>
              <h2 className="mt-4 text-base font-bold text-content">{title}</h2>
              <p className="mt-1 text-sm leading-relaxed text-content-soft">{copy}</p>
            </Link>
          </motion.div>
        ))}
      </section>

      <motion.p
        role="status"
        className="rounded-2xl border border-amber-300/25 bg-amber-300/5 p-4 text-sm text-content-soft"
        initial={reduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: reduceMotion ? 0 : 0.35, delay: reduceMotion ? 0 : 0.34 }}
      >
        {t("dashboard.metricsUnavailableCopy")}
      </motion.p>
    </div>
  );
}
