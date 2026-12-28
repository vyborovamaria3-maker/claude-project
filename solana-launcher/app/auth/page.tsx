import PublicLandingPage from "@/components/PublicLandingPage";

export const dynamic = "force-dynamic";

export default function AuthPage() {
  return <PublicLandingPage localTelegramTest={process.env.POTAPOFF_LOCAL_TELEGRAM_TEST_MODE === "1"} />;
}
