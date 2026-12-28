/** No login data, account choice, phone, return URL or user input travels in this link.
 * Telegram resolves usernames in its currently selected account; there is no
 * documented deep-link option that switches a desktop client to the Test Server.
 */
export const TEST_BOT_NAME = "testpotapoffbot";
export const TEST_BOT_LINK = "tg://resolve?domain=testpotapoffbot";
export const TEST_BOT_HINT =
  "В Telegram Desktop выберите аккаунт Test Server, затем откройте бота @testpotapoffbot и нажмите «Открыть POTAPoff».";

export function testBotDestination(hostname: string): string | null {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname.toLowerCase()) ? TEST_BOT_LINK : null;
}

export function launchLocalTestBot(showMessage: (message: string) => void): void {
  const url = testBotDestination(window.location.hostname);
  if (!url) {
    showMessage("Тестовый вход доступен только на этом компьютере.");
    return;
  }
  showMessage(TEST_BOT_HINT);
  // Stay on the landing if Telegram is unavailable. Never navigate to a
  // production t.me page that might have an unrelated bot of the same name.
  window.location.assign(url);
}
