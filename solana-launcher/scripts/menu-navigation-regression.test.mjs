import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { siteDesign } from "../lib/siteDesign.ts";
import { ANALYSIS_TABS } from "../lib/trade/unified-analysis-state.ts";

const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const exists = (file) => existsSync(fileURLToPath(new URL("../" + file, import.meta.url)));
test("only the requested four global trade-menu entries are removed", () => {
  assert.deepEqual(siteDesign.nav.trade.map(x => x.href), ["/trade-dashboard", "/trade/analysis", "/tg-collector"]);
  assert.deepEqual(siteDesign.nav.launch.map(x => x.href), ["/launch-dashboard", "/token-launch", "/bundles", "/cto-wallets"]);
  assert.deepEqual(siteDesign.nav.common.map(x => x.href), ["/database", "/database/wallets", "/market-overview", "/settings"]);
  const all = [...siteDesign.nav.trade, ...siteDesign.nav.launch, ...siteDesign.nav.common];
  for (const href of ["/trade/kols-twitter", "/trade/leaderboard", "/trade/history", "/tginvite", "/settings/tginvite"]) {
    assert.equal(all.some(item => item.href === href), false, href);
  }
});
test("Settings provides an explicit non-prefetched, localized TG Invite link", () => {
  const page = read("app/settings/page.tsx");
  assert.match(page, /<Link\s+href="\/settings\/tginvite"\s+prefetch=\{false\}\s+aria-label=\{t\("nav\.tgInvite"\)\}\s+data-tag="settings\.link\.tg_invite"/);
  assert.match(page, /data-tag="settings\.tab\.tginvite"\>\{t\("nav\.tgInvite"\)\}/);
  assert.equal((page.match(/href="\/settings\/tginvite"/g) || []).length, 1);
});
test("desktop and mobile navigation share the same menu configuration", () => {
  const shell = read("components/AppShell.tsx");
  assert.equal((shell.match(/<SidebarNav\s*\/>/g) || []).length, 2);
  assert.match(shell, /role="dialog" aria-modal="true" aria-label="Navigation"/);
  const sidebar = read("components/SidebarNav.tsx");
  assert.match(sidebar, /siteDesign\.nav\[activeTab\]/);
  assert.match(sidebar, /siteDesign\.nav\.common/);
});
test("underlying routes, legacy invite redirects and auth guard remain available", () => {
  for (const route of ["app/trade/kols-twitter/page.tsx", "app/trade/leaderboard/page.tsx", "app/trade/history/page.tsx", "app/settings/tginvite/page.tsx", "app/miniapp/page.tsx"]) assert.ok(exists(route), route);
  assert.match(read("app/tginvite/page.tsx"), /redirect\("\/settings\/tginvite"\)/);
  assert.match(read("app/trade/tginvite/page.tsx"), /redirect\("\/settings\/tginvite"\)/);
  assert.match(read("app/settings/tginvite/page.tsx"), /TGInviteClient/);
  assert.match(read("lib/tginvite-auth.ts"), /Active subscription required/);
  assert.match(read("app/api/tginvite/invite/route.ts"), /requireTGInviteUser/);
});
test("the unified analysis X/Twitter mode remains one of its six internal modes", () => {
  assert.deepEqual(ANALYSIS_TABS.map(x => x.id), ["overview", "blockchain", "telegram", "twitter", "kols", "ai"]);
});
