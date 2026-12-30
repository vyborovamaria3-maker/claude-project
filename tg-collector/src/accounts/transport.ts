import { MTProxyTransport, SocksTransport } from "teleproto";
import type { TgProxyTransport } from "../runtime/proxy.js";

export function telegramTransport(proxy: TgProxyTransport | undefined) {
  if (!proxy) return undefined;
  if ("MTProxy" in proxy) {
    return new MTProxyTransport({
      host: proxy.ip, port: proxy.port, secret: proxy.secret,
    });
  }
  return new SocksTransport({
    host: proxy.ip, port: proxy.port, version: proxy.socksType,
    username: proxy.username, password: proxy.password, timeout: proxy.timeout,
  });
}
