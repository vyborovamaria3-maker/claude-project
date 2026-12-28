import LoginPageView from "@/components/LoginPage";

export const dynamic = "force-dynamic";

export default function LoginRoutePage() {
  return <LoginPageView localTelegramTest={process.env.POTAPOFF_LOCAL_TELEGRAM_TEST_MODE === "1"} />;
}
