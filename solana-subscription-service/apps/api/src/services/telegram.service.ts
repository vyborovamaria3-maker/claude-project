import { NotificationStatus, NotificationType, type User } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";

export async function deliverTelegramMessage(chatId: string, message: string): Promise<boolean> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "Open subscription", web_app: { url: env.TELEGRAM_WEBAPP_URL } }]]
        }
      })
    });

    if (!response.ok) return false;
    // Telegram's JSON envelope can report a failure even on an HTTP success.
    const result = await response.json() as { ok?: boolean };
    return result.ok === true;
  } catch {
    return false;
  }
}

export async function sendTelegramMessage(user: Pick<User, "id" | "telegramId">, message: string, type: NotificationType): Promise<boolean> {
  const delivered = await deliverTelegramMessage(user.telegramId, message);
  try {
    await prisma.notificationLog.create({
      data: {
        userId: user.id, telegramChatId: user.telegramId, message, type,
        status: delivered ? NotificationStatus.SENT : NotificationStatus.FAILED,
        error: delivered ? null : "Telegram delivery failed or outcome unknown",
      },
    });
  } catch {
    // Do not reclassify a successful provider response as a failed delivery.
    // Maintenance uses the durable outbox instead of this convenience helper.
    console.error("Unable to persist Telegram notification audit");
  }
  return delivered;
}

export function appLink(path = "/dashboard") {
  return `${env.WEB_PUBLIC_URL}${path}`;
}
