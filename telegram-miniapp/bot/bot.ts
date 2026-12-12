import dotenv from 'dotenv';
import { Telegraf } from 'telegraf';

dotenv.config();

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

const BOT_TOKEN = requireEnv('BOT_TOKEN');
const WEBAPP_URL = requireEnv('WEBAPP_URL');

const bot = new Telegraf(BOT_TOKEN);

bot.start(async (ctx) => {
  const username = ctx.from.username || ctx.from.first_name || 'User';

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

  await ctx.reply(welcomeMessage, keyboard);
});

bot.help(async (ctx) => {
  const helpMessage = `
❓ <b>Как пользоваться:</b>

1️⃣ Нажмите "🚀 Открыть Premium App"
2️⃣ Нажмите "Pay 1000 USDT"
3️⃣ Подтвердите оплату в Phantom/Solflare
4️⃣ Подписка активируется автоматически!

⚡️ Платёж проходит через Solana Pay — быстро и безопасно.
  `.trim();

  await ctx.reply(helpMessage, { parse_mode: 'HTML' });
});

bot.command('status', async (ctx) => {
  await ctx.reply(
    `🔍 Проверка статуса подписки...\n\nUser ID: <code>${ctx.from.id}</code>\n\nОткройте Mini App для подробной информации.`,
    { parse_mode: 'HTML' }
  );
});

bot.on('web_app_data', async (ctx) => {
  let data;
  try {
    data = JSON.parse(ctx.message.web_app_data.data);
  } catch {
    console.warn('Failed to parse WebApp data');
    return;
  }
  if (data?.action === 'payment_initiated') {
    await ctx.reply(
      '💳 Платёж создан!\n\nПожалуйста, завершите оплату в вашем кошельке.\nПосле подтверждения подписка активируется автоматически.'
    );
  }
});

let lastUpdateErrorLog = 0;
bot.catch(() => {
  const now = Date.now();
  if (now - lastUpdateErrorLog > 60_000) {
    console.error('Failed to handle a Telegram update');
    lastUpdateErrorLog = now;
  }
});

void bot.launch({}, () => {
  process.once('SIGINT', () => bot.stop('SIGINT'));
  process.once('SIGTERM', () => bot.stop('SIGTERM'));
  console.log('Telegram Mini App bot is starting polling');
}).catch(() => {
  console.error('Telegram Mini App bot failed to start or poll');
  process.exitCode = 1;
});
