import TelegramBot, { type TelegramBotOptions } from 'node-telegram-bot-api';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

export function createMiniAppBot(
  config: { token: string; webappUrl: string },
  options: TelegramBotOptions = { polling: false },
): TelegramBot {
  const BOT_TOKEN = config.token;
  const WEBAPP_URL = config.webappUrl;

  const bot = new TelegramBot(BOT_TOKEN, options);

  async function respond(...args: Parameters<TelegramBot['sendMessage']>): Promise<void> {
    try { await bot.sendMessage(...args); }
    catch { console.error('Telegram response failed'); }
  }

  let lastPollingErrorLog = 0;
  const POLLING_ERROR_THROTTLE_MS = 60_000;

  bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    const username = msg.from?.username || msg.from?.first_name || 'User';

    console.log(`👤 User ${username} (${msg.from?.id}) started the bot`);

    const welcomeMessage = `
👋 Привет, ${username}!

🚀 Добро пожаловать в Premium Trading Terminal

💎 Получите доступ к эксклюзивным функциям:
• Анализ токенов в реальном времени
• Продвинутые торговые инструменты
• Приоритетная поддержка
• Доступ на 1 год

💰 Стоимость: 1000 USDT (оплата через Solana Pay)

Нажмите кнопку ниже, чтобы открыть приложение:
  `.trim();

    const keyboard = {
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '🚀 Открыть Premium App',
              web_app: { url: WEBAPP_URL }
            }
          ],
          [
            {
              text: '💬 Поддержка',
              url: 'https://t.me/support'
            }
          ]
        ]
      }
    };

    await respond(chatId, welcomeMessage, keyboard);
  });

  bot.onText(/\/help/, async (msg) => {
    const chatId = msg.chat.id;

    const helpMessage = `
❓ <b>Как пользоваться:</b>

1️⃣ Нажмите "🚀 Открыть Premium App"
2️⃣ Нажмите "Pay 1000 USDT"
3️⃣ Подтвердите оплату в Phantom/Solflare
4️⃣ Подписка активируется автоматически!

⚡️ Платёж проходит через Solana Pay — быстро и безопасно.
  `.trim();

    await respond(chatId, helpMessage, { parse_mode: 'HTML' });
  });

  bot.onText(/\/status/, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from?.id;

    await respond(
      chatId,
      `🔍 Проверка статуса подписки...\n\nUser ID: <code>${userId}</code>\n\nОткройте Mini App для подробной информации.`,
      { parse_mode: 'HTML' }
    );
  });

  bot.on('message', async (msg) => {
    if (msg.web_app_data) {
      console.log('📩 WebApp data received');

      try {
        const data = JSON.parse(msg.web_app_data.data);

        if (data.action === 'payment_initiated') {
          await respond(
            msg.chat.id,
            '💳 Платёж создан!\n\nПожалуйста, завершите оплату в вашем кошельке.\nПосле подтверждения подписка активируется автоматически.'
          );
        }
      } catch {
        console.log('Failed to parse WebApp data');
      }
    }
  });

  bot.on('polling_error', (error) => {
    const now = Date.now();
    if (now - lastPollingErrorLog > POLLING_ERROR_THROTTLE_MS) {
      console.error('Polling error:', error instanceof Error ? error.name : 'UnknownError');
      lastPollingErrorLog = now;
    }
  });

  return bot;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  dotenv.config();
  const bot = createMiniAppBot({ token: requireEnv('BOT_TOKEN'), webappUrl: requireEnv('WEBAPP_URL') }, { polling: true });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { await bot.stopPolling(); process.exitCode = 0; }
    catch { console.error('Unable to stop polling cleanly'); process.exitCode = 1; }
  };
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
  console.log('Bot started; waiting for messages');
}
