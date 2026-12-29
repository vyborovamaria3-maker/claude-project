import assert from "node:assert/strict";
import { chromium } from "playwright";
import { xDossierFixture } from "../../scripts/x-dossier-fixture.mjs";
import { telegramDossierFixture } from "../../scripts/telegram-dossier-fixture.mjs";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:3000";
const MINT = "Bi6z17iWRMRejRHM56LHEdD5UQVsoexho5aeTR7kpump";
const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
    serviceWorkers: "block",
  });
  try {
    const page = await context.newPage();

    await page.goto(`${BASE_URL}/trade/analysis`, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("load");
    let requestedMint = null;
    let analysisRequests = 0;
    let dossierRequests=0;
    let telegramDossierRequests=0;
    let xDossierRequests=0;
    let xLiveRequests=0,telegramLiveRequests=0;
    // Keep the entire fixture local. All non-analysis trade sources report
    // unavailable, so no provider or paid AI result is required by this test.
    await page.route(url => url.pathname.startsWith("/api/trade/") &&
      url.pathname !== "/api/trade/analyze-stream", route => {
      const u=new URL(route.request().url());
      if(u.pathname==="/api/trade/dev-history"&&u.searchParams.get("view")==="dossier")dossierRequests++;
      if(u.pathname==="/api/trade/x-live"){
        xLiveRequests++;assert.equal(route.request().method(),"POST");assert.equal(u.searchParams.get("mint"),MINT);
        return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({version:1,mint:MINT,checkedAt:"2026-12-30T00:00:00Z",scope:"bounded_public_web_search",complete:false,archiveSaved:false,verifiedSession:true,ticker:null,tickerVerified:false,fromCache:false,status:"inconclusive",rows:[]})});
      }
      if(u.pathname==="/api/trade/telegram-public-query"){
        telegramLiveRequests++;assert.equal(route.request().method(),"POST");assert.equal(u.searchParams.get("mint"),MINT);
      }
      if(u.pathname==="/api/trade/x-dossier"){
        xDossierRequests++;assert.equal(route.request().method(),"GET");assert.equal(u.searchParams.get("mint"),MINT);
        return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(xDossierFixture(MINT))});
      }
      if(u.pathname==="/api/trade/telegram-dossier"){
        telegramDossierRequests++;
        assert.equal(route.request().method(),"GET");assert.equal(u.searchParams.get("mint"),MINT);
        return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(telegramDossierFixture(MINT))});
      }
      return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"offline_fixture_source_unavailable"})});
    });
    const fixtures = ["5", "6", "7"].map(c => c.repeat(32));
    const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const now = Math.floor(Date.now()/1000);
    const trades = Array.from({length:137},(_,i)=>({
      sig:"8".repeat(85)+alphabet[Math.floor(i/58)]+alphabet[i%58]+"9",
      w:fixtures[i%3],ts:now-180+i,t:i<100?1:0,s:1,n:100,p:.01,
    }));
    const wallets=fixtures.map(address=>{
      const w=trades.filter(r=>r.w===address);
      return {address,buys:w.filter(r=>r.t===1).length,sells:w.filter(r=>r.t===0).length,
        volumeSol:w.length,pnlSol:0,pnlPercent:0,pnlComplete:false,solBalance:null,
        tokenBalanceUsd:0,isFresh:false,isSmart:false,isWashTrader:false,relatedCount:0};
    });
    await page.route(url => url.pathname === "/api/trade/analyze-stream", async route => {
      analysisRequests += 1;
      requestedMint = new URL(route.request().url()).searchParams.get("mint");
      await route.fulfill({
        status: 200,
        contentType: "application/x-ndjson",
        body: JSON.stringify({
          type: "final",
          mint: MINT,
          summary: { totalVolumeSol: 137, totalVolumeUsd: null,
                     totalTrades: 137, uniqueWallets: 3, historyTruncated:true },
          wallets,
          dev: null,
          bundles: [],
          timeline: [],
          trades,
          truncated:true,
          fetchedAt: Date.now(),
        }) + "\n",
      });
    });

    await page.evaluate(mint => navigator.clipboard.writeText(mint), MINT);
    await page.locator('[data-tag="trade.paste_btn"]').click();
    await page.waitForFunction(
      expected => document.querySelector('[data-tag="trade.search_input"]')?.value === expected,
      MINT,
    );
    const analysisResponsePromise = page.waitForResponse(response =>
      response.url().includes("/api/trade/analyze-stream?") &&
      response.request().method() === "GET"
    );
    await page.locator('[data-tag="trade.search_submit"]').click();
    const analysisResponse = await analysisResponsePromise;
    assert.equal(analysisResponse.status(), 200, "Analysis request must succeed");
    assert.equal(requestedMint, MINT, "Analysis must use the pasted mint");
    await page.waitForURL(url => url.searchParams.get("mint") === MINT);
    const report = page.getByRole("region", {name:"Общий вывод по источникам"});
    await report.getByText(/Блокчейн: 137 подписей/).waitFor({state:"visible"});
    await report.getByText("Кошельки и качество входов", {exact:true}).click();
    await report.getByRole("link",{name:/55555…5555/}).waitFor({state:"visible"});
    // The evidence-first workspace opens on wallet profiles. All observed wallets
    // and the old detailed trade statistics remain accessible without new streams.
    await page.getByRole("button",{name:"Подробнее: Блокчейн"}).click();
    await page.waitForURL(url => url.searchParams.get("mint") === MINT &&
      url.searchParams.get("tab") === "blockchain");
    const chain=page.locator('[data-tag="trade.analysis.tab.blockchain"]');
    await chain.getByRole("heading",{name:"Кто стоит за сделками"}).waitFor({state:"visible"});
    assert.equal(await chain.getByRole("tab",{name:"Профили кошельков"}).getAttribute("aria-selected"),"true");
    assert.equal(await chain.locator('[data-tag="trade.analysis.wallet-profile"]').count(),3);
    await chain.getByText("137 валидных отображаемых операций",{exact:true}).waitFor({state:"visible"});
    const participants=chain.locator('[data-tag="trade.analysis.wallet-table"]');
    assert.equal(await participants.evaluate(e=>e.open),false,"Full wallet table must start collapsed");
    await participants.locator("summary").press("Enter");
    assert.equal(await participants.evaluate(e=>e.open),true);
    assert.equal(await participants.locator("tbody tr").count(),3);
    await participants.locator("summary").press("Enter");
    assert.equal(await participants.evaluate(e=>e.open),false);
    assert.equal(dossierRequests,0,"Opening wallets must not request the DEV archive");
    await chain.getByRole("tab",{name:"DEV · досье"}).click();
    await chain.getByText(/Локальный DEV-архив не вернул проверяемый ответ/).waitFor({state:"visible"});
    assert.equal(dossierRequests,1,"DEV archive is requested explicitly, exactly once");
    await chain.getByRole("tab",{name:"Транзакции",exact:true}).click();
    await chain.getByRole("button", { name: /Trades\s+137\b/ })
      .waitFor({ state: "visible" });
    assert.equal(analysisRequests,1,"Opening details must use the existing analysis, without a new stream");

    // The Telegram tab uses the same primary Analyze result. Opening the
    // channel dossier, keyboard disclosure, and tab switches never fetch.
    await page.getByRole("button",{name:"Telegram",exact:true}).click();
    await page.waitForURL(url=>url.searchParams.get("tab")==="telegram"&&url.searchParams.get("mint")===MINT);
    const telegram=page.locator('[data-tag="trade.analysis.telegram-archive"]');
    const verdict=telegram.locator('[data-tag="trade.analysis.telegram-verdict"]');
    await verdict.getByText(/Есть наблюдаемый явный колл/).waitFor({state:"visible"});
    const firstChannel=telegram.getByRole("button",{name:/@fixture_alpha/});
    await firstChannel.waitFor({state:"visible"});
    assert.equal(await firstChannel.getAttribute("aria-expanded"),"false");
    await firstChannel.press("Enter");
    const channel=telegram.locator('[data-tag="trade.analysis.telegram-dossier-expanded"]');
    await channel.getByRole("heading",{name:"Поведение цены после колла"}).waitFor({state:"visible"});
    assert.equal(await firstChannel.getAttribute("aria-expanded"),"true");
    assert.ok(await telegram.evaluate(e=>e.firstElementChild?.getAttribute("data-tag")==="trade.analysis.telegram-verdict"));
    const originalViewport=page.viewportSize();
    await page.setViewportSize({width:390,height:844});
    assert.ok(await telegram.evaluate(e=>e.scrollWidth<=e.clientWidth+1),"Telegram workspace has no horizontal page overflow on narrow viewport");
    if(originalViewport)await page.setViewportSize(originalViewport);
    assert.equal(await telegram.locator('[data-tag="trade.analysis.telegram-feature-table"]').evaluate(e=>e.open),false);
    await telegram.locator('[data-tag="trade.analysis.telegram-feature-table"] summary').press("Enter");
    assert.equal(await telegram.locator('[data-tag="trade.analysis.telegram-feature-table"]').evaluate(e=>e.open),true);
    await channel.getByRole("button",{name:"Свернуть досье −"}).click();
    assert.equal(await firstChannel.getAttribute("aria-expanded"),"false");
    assert.equal(telegramDossierRequests,1,"Only main Analyze owns the Telegram dossier source");
    assert.equal(analysisRequests,1,"Telegram navigation never starts a chain stream");

    await page.getByRole("button",{name:"X / Twitter",exact:true}).click();
    await page.waitForURL(url=>url.searchParams.get("tab")==="twitter"&&url.searchParams.get("mint")===MINT);
    const x=page.locator('[data-tag="trade.analysis.x-intelligence"]');
    const xVerdict=x.getByRole("region",{name:"Общий вывод по X-анализу токена"});
    await xVerdict.getByText("Есть подтверждённые публикации в сохранённой выборке").waitFor({state:"visible"});
    const author=x.getByRole("button",{name:/@fixture_x/});await author.press("Enter");
    const authorDossier=x.getByRole("region",{name:"Досье @fixture_x"});
    await authorDossier.getByRole("heading",{name:"Окна после публикации"}).waitFor({state:"visible"});
    assert.equal(await author.getAttribute("aria-expanded"),"true");
    assert.ok(await x.evaluate(e=>e.firstElementChild?.getAttribute("aria-label")==="Общий вывод по X-анализу токена"));
    await page.setViewportSize({width:390,height:844});
    assert.ok(await x.evaluate(e=>e.scrollWidth<=e.clientWidth+1),"X workspace has no horizontal page overflow");
    if(originalViewport)await page.setViewportSize(originalViewport);
    await authorDossier.getByRole("button",{name:"Свернуть досье"}).click();
    assert.equal(await author.getAttribute("aria-expanded"),"false");
    assert.equal(xDossierRequests,1,"Only main Analyze owns X dossier GET");
    assert.equal(xLiveRequests,1,"Only main Analyze owns X live POST");
    assert.equal(telegramLiveRequests,1,"Only main Analyze owns Telegram live POST");
    await page.getByRole("region",{name:"Свежая публичная выборка X"}).waitFor();
    assert.equal(analysisRequests,1,"No additional chain stream on X navigation");

    // Test invalid input on a fresh tab to avoid state persisted by the
    // successful analysis and in-flight navigation from the previous scenario.
    const invalidPage = await context.newPage();
    try {
      let invalidRequests = 0;
      await invalidPage.route(url => url.pathname === "/api/trade/analyze-stream", async route => {
        invalidRequests += 1;
        await route.abort();
      });
      await invalidPage.goto(`${BASE_URL}/trade/analysis`, { waitUntil: "domcontentloaded" });
      await invalidPage.waitForLoadState("load");
      const input = invalidPage.locator('[data-tag="trade.search_input"]');
      const submit = invalidPage.locator('[data-tag="trade.search_submit"]');
      // A freshly loaded Next.js page can show server-rendered form controls
      // before React hydration. Retry the real input interaction until its
      // observable enabled state confirms that the change handler is attached.
      for (let attempt = 0; attempt < 20 && !(await submit.isEnabled()); attempt++) {
        await input.fill("");
        await input.fill("invalid mint");
        if (!(await submit.isEnabled())) await invalidPage.waitForTimeout(100);
      }
      assert(await submit.isEnabled(), "SearchBar did not become interactive");
      await submit.click();
      await invalidPage.getByText(/Некорректный mint/).waitFor({ state: "visible" });
      assert.equal(invalidRequests, 0, "Invalid input must never initiate an analysis");
      assert.equal(new URL(invalidPage.url()).searchParams.get("mint"), null,
        "Invalid input must not navigate to analysis results");
    } finally {
      await invalidPage.close();
    }
  } finally {
    await context.close();
  }
} finally {
  await browser.close();
}
