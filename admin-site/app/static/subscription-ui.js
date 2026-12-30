(() => {
  const nav = document.querySelector("#subscriptionNav");
  const navigation = document.querySelector("#navigation");
  const refreshButton = document.querySelector("#refreshButton");
  const content = document.querySelector("#content");
  const title = document.querySelector("#viewTitle");
  if (!nav || !navigation || !refreshButton || !content || !title) return;

  let active = false;

  function notify(message, isError = false) {
    const toast = document.querySelector("#toast");
    if (!toast) return;
    toast.textContent = message;
    toast.className = `toast show${isError ? " error" : ""}`;
    window.clearTimeout(notify.timer);
    notify.timer = window.setTimeout(() => {
      toast.className = "toast";
    }, 3200);
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });

    if (response.status === 401) {
      document.querySelector("#appView")?.classList.add("hidden");
      document.querySelector("#loginView")?.classList.remove("hidden");
      throw new Error("Требуется вход");
    }

    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    if (!response.ok) {
      const detail = body?.detail;
      const message = Array.isArray(detail)
        ? detail.map((item) => item?.msg || "Некорректное значение").join("; ")
        : detail || `HTTP ${response.status}`;
      throw new Error(message);
    }
    return body || {};
  }

  function setModeSummary(data) {
    const mode = document.querySelector("#subscriptionMode");
    const hint = document.querySelector("#subscriptionModeHint");
    if (!mode || !hint) return;

    const sol = Number(data.monthly_price_sol || 0);
    const usdt = Number(data.monthly_price_usdt || 0);
    const walletReady = Boolean((data.solana_recipient_wallet || "").trim());

    if (data.free_demo_enabled) {
      mode.textContent = "TEST MODE";
      mode.className = "subscription-mode test";
      hint.textContent = `Бесплатный доступ на ${data.demo_days} дн. Платная активация временно отключена.`;
      return;
    }

    mode.textContent = "PAID MODE";
    mode.className = "subscription-mode paid";
    if (!walletReady) {
      hint.textContent = "Укажите публичный Solana-кошелёк, иначе платёжные кнопки будут недоступны.";
    } else if (sol <= 0 && usdt <= 0) {
      hint.textContent = "Укажите цену SOL и/или USDT, чтобы включить платную активацию.";
    } else {
      hint.textContent = "Платная активация настроена. TEST выключен.";
    }
  }

  function populate(data) {
    document.querySelector("#subscriptionSol").value = data.monthly_price_sol ?? "0";
    document.querySelector("#subscriptionUsdt").value = data.monthly_price_usdt ?? "0";
    document.querySelector("#subscriptionDemoEnabled").checked = Boolean(data.free_demo_enabled);
    document.querySelector("#subscriptionDemoDays").value = data.demo_days ?? 30;
    document.querySelector("#subscriptionWallet").value = data.solana_recipient_wallet || "";
    setModeSummary(data);
  }

  async function renderTestWebsitePrices() {
    // Separate from the DEMO toggle: a pricing outage must not remove demo controls.
    // Local policy cannot debit a wallet, update production tariffs or turn on payments in Telegram.
    const host = document.createElement("section");
    host.className = "section";
    host.setAttribute("aria-labelledby", "testPriceHeading");
    host.innerHTML = `
      <div class="section-head"><div>
        <p class="eyebrow">САЙТ · СЕТЬ SOLANA · ТЕСТ</p>
        <h3 id="testPriceHeading">Тариф подписки на 30 дней</h3>
        <p>Покупатель сможет выбрать SOL или USDT (SPL) в сети Solana. Цены независимы: автопересчёта нет.
        Здесь сохраняются только локальные тестовые тарифы. Реальные списания отключены.</p>
      </div></div>
      <form class="subscription-form" id="testWebsitePricesForm">
        <fieldset id="testWebsitePriceFields" class="subscription-grid two" disabled>
          <legend>Цена в каждой валюте</legend>
          <label>Оплата в SOL
            <input id="localMonthlySOL" type="text" inputmode="decimal" maxlength="28" required autocomplete="off" placeholder="Например, 0,10">
            <small>До 9 знаков после запятой; 0 отключает SOL.</small>
          </label>
          <label>Оплата в USDT (Solana)
            <input id="localMonthlyUSDT" type="text" inputmode="decimal" maxlength="28" required autocomplete="off" placeholder="Например, 12,50">
            <small>До 6 знаков после запятой; 0 отключает USDT.</small>
          </label>
        </fieldset>
        <div class="subscription-actions">
          <span id="testWebsitePriceState" class="muted" role="status" aria-live="polite">Загрузка цен…</span>
          <button id="testWebsitePricesReload" type="button">Обновить цены</button>
          <button id="testWebsitePricesSave" class="primary" type="submit" disabled>Сохранить цены</button>
        </div>
      </form>`;
    content.appendChild(host);
    const el = (id) => host.querySelector("#" + id);
    const form = el("testWebsitePricesForm"), fields = el("testWebsitePriceFields");
    const sol = el("localMonthlySOL"), usdt = el("localMonthlyUSDT"), save = el("testWebsitePricesSave");
    const status = el("testWebsitePriceState"), reloadButton = el("testWebsitePricesReload");
    const path = "/api/subscription-settings/telegram-test/prices";
    let current = null, busy = false;
    const validDecimal = (i, precision) => {
      const v = i.value.trim().replace(",", ".");
      if (!new RegExp("^[0-9]{1,16}(?:\\.[0-9]{1," + precision + "})?$").test(v)) return null;
      const [whole, fraction = ""] = v.split(".");
      const w = whole.replace(/^0+(?=[0-9])/, ""), f = fraction.replace(/0+$/, "");
      if (BigInt(whole + fraction.padEnd(precision, "0")) > 9007199254740991n) return null;
      return f ? w + "." + f : w;
    };
    function state(value) {
      if (value.scope !== "test-website-prices" || value.network !== "solana" ||
          value.live_payments_enabled !== false || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
          typeof value.monthly_price_sol !== "string" || typeof value.monthly_price_usdt !== "string" ||
          validDecimal({value: value.monthly_price_sol},9) === null || validDecimal({value: value.monthly_price_usdt},6) === null)
        throw new Error("Не удалось проверить источник тарифов.");
      current = value;
      sol.value = value.monthly_price_sol; usdt.value = value.monthly_price_usdt;
      let methods = [];
      if (value.monthly_price_sol !== "0") methods.push("SOL");
      if (value.monthly_price_usdt !== "0") methods.push("USDT");
      status.textContent = methods.length ? "Тестовая цена задана: " + methods.join(" и ") + "." : "Оба способа оплаты выключены.";
    }
    function sync() {
      fields.disabled = !current || busy; reloadButton.disabled = busy;
      const a = validDecimal(sol,9), b = validDecimal(usdt,6);
      save.disabled = !current || busy || a === null || b === null ||
        (a === current.monthly_price_sol && b === current.monthly_price_usdt);
      if (current && !busy && (a === null || b === null))
        status.textContent = "Введите неотрицательные цены: SOL до 9 знаков, USDT до 6.";
    }
    async function reload() {
      if (busy) return;
      busy = true; sync();
      try { state(await request(path, {cache:"no-store"})); }
      catch (err) { current = null; status.textContent = err.message || "Не удалось загрузить тестовые цены."; }
      finally { busy = false; sync(); }
    }
    form.addEventListener("input", () => {
      status.textContent = "Изменения не сохранены."; sync();
    });
    reloadButton.addEventListener("click", reload);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy || save.disabled || !current) return;
      const payload = {monthly_price_sol:validDecimal(sol,9), monthly_price_usdt:validDecimal(usdt,6),
                       expected_revision:current.revision};
      if (payload.monthly_price_sol === null || payload.monthly_price_usdt === null) return;
      busy = true; sync();
      try {
        if (current.session_only === true) {
          if (typeof window.confirmLocalAction !== "function") {
            status.textContent = "Не удалось открыть подтверждение. Обновите страницу."; return;
          }
          const accepted = await window.confirmLocalAction({
            title:"Подтвердить изменение тестовых тарифов?",
            rows:[["SOL",current.monthly_price_sol + " → " + payload.monthly_price_sol],
                  ["USDT (Solana)",current.monthly_price_usdt + " → " + payload.monthly_price_usdt],
                  ["Ревизия",String(payload.expected_revision)]],
            consequence:"Сохраняются только локальные тестовые цены на 30 дней. Платежи, кошелёк получателя и реальные тарифы не изменятся."
          });
          if (!accepted) { status.textContent = "Изменения не сохранены."; return; }
          payload.confirm_revision = payload.expected_revision;
        }
        status.textContent = "Сохраняем тестовые цены…";
        state(await request(path,{method:"PUT",body:JSON.stringify(payload)}));
        status.textContent = "Тестовые цены сохранены. " + status.textContent;
      } catch (err) { status.textContent = err.message || "Не удалось подтвердить сохранение."; }
      finally { busy = false; sync(); }
    });
    await reload();
  }

  async function renderTestDemo() {
    // The test editor and real pricing are independent; only an explicit 404
    // selects the normal editor. A storage, permission or network failure is not "disabled".
    const path = "/api/subscription-settings/telegram-test";
    const response = await fetch(path, { credentials: "same-origin", cache: "no-store" });
    if (response.status === 404) return false;
    if (!response.ok) throw new Error("Панель тестового доступа недоступна. Настройки не изменены.");
    const initial = await response.json();
    if (initial.scope !== "telegram-test-only" || initial.payments_enabled !== false ||
        typeof initial.enabled !== "boolean" || !Number.isSafeInteger(initial.revision)) {
      throw new Error("Не удалось проверить настройки тестового профиля.");
    }
    if (!active) return true;
    content.innerHTML = `
      <section class="section" aria-labelledby="tgDemoTitle">
        <p class="eyebrow">TELEGRAM TEST SERVER</p>
        <h3 id="tgDemoTitle">Демо-доступ</h3>
        <p>Только для @testpotapoffbot. Платежи и обычные подписки не меняются. Для входа запустите тестовое Mini App на этом ПК.</p>
        <label class="subscription-toggle-row">
          <span><strong>Разрешить демо на 7 дней</strong><small>Когда выключено, новые и уже выданные тестовые доступы приостановлены.</small></span>
          <input id="tgDemoSwitch" type="checkbox" />
        </label>
        <div class="subscription-actions">
          <span id="tgDemoState" role="status" aria-live="polite"></span>
          <button id="tgDemoSave" class="primary" type="button">Сохранить</button>
        </div>
      </section>`;
    const field = content.querySelector("#tgDemoSwitch");
    const save = content.querySelector("#tgDemoSave");
    const output = content.querySelector("#tgDemoState");
    let current = initial;
    function paint(next) {
      current = next;
      field.checked = next.enabled;
      output.textContent = next.enabled ? "Демо включено" : "Демо выключено";
      save.disabled = true;
    }
    paint(initial);
    field.addEventListener("change", () => { save.disabled = field.checked === current.enabled; });
    save.addEventListener("click", async () => {
      save.disabled = field.disabled = true;
      output.textContent = "Сохраняем…";
      try {
        const next = await request(path, { method: "PUT", body: JSON.stringify({
          enabled: field.checked, expected_revision: current.revision
        }) });
        paint(next);
      } catch {
        field.checked = current.enabled;
        output.textContent = "Изменение не подтверждено. Обновите панель и проверьте состояние.";
      } finally { field.disabled = false; }
    });
    void renderTestWebsitePrices();
    return true;
  }

  async function render() {
    active = true;
    document.querySelectorAll(".nav-item").forEach((item) => item.classList.remove("active"));
    nav.classList.add("active");
    title.textContent = "Подписка / Mini App";

    try {
      if (await renderTestDemo()) return;
    } catch (error) {
      if (active) content.textContent = error.message || "Тестовые настройки недоступны.";
      return;
    }
    if (!active) return;
    content.innerHTML = `
      <div class="subscription-headline">
        <div>
          <p class="eyebrow">TELEGRAM MINI APP / ACCESS CONTROL</p>
          <h3>Настройки подписки</h3>
          <p class="muted">Одна панель для цен, TEST-режима и кошелька получателя. Изменения применяются к тем же настройкам, которые использует Mini App.</p>
        </div>
        <div>
          <div id="subscriptionMode" class="subscription-mode">Загрузка…</div>
          <p id="subscriptionModeHint" class="subscription-mode-hint"></p>
        </div>
      </div>

      <form id="subscriptionForm" class="subscription-form">
        <section class="section">
          <div class="section-head">
            <div>
              <h3>Оплата</h3>
              <p>Месячная стоимость доступа. Можно включить одну или обе валюты.</p>
            </div>
          </div>
          <div class="subscription-grid two">
            <label>
              Цена за месяц, SOL
              <input id="subscriptionSol" type="number" min="0" step="0.000000001" inputmode="decimal" required />
              <small>0 = кнопка SOL отключена</small>
            </label>
            <label>
              Цена за месяц, USDT
              <input id="subscriptionUsdt" type="number" min="0" step="0.000001" inputmode="decimal" required />
              <small>0 = кнопка USDT отключена</small>
            </label>
          </div>
          <label class="subscription-wallet">
            Публичный Solana-кошелёк для получения оплаты
            <input id="subscriptionWallet" maxlength="64" autocomplete="off" placeholder="Solana public address" />
            <small>Только публичный адрес. Seed/private key здесь никогда не нужен.</small>
          </label>
        </section>

        <section class="section">
          <div class="section-head">
            <div>
              <h3>TEST-режим</h3>
              <p>При включении пользователь получает бесплатный доступ без оплаты.</p>
            </div>
          </div>
          <label class="subscription-toggle-row">
            <span>
              <strong>Бесплатный TEST</strong>
              <small>Платные SOL/USDT checkout будут отключены, пока TEST включён.</small>
            </span>
            <input id="subscriptionDemoEnabled" type="checkbox" />
          </label>
          <label>
            Срок тестового доступа, дней
            <input id="subscriptionDemoDays" type="number" min="1" max="3650" step="1" required />
          </label>
        </section>

        <div class="subscription-actions">
          <span id="subscriptionSaveStatus" class="muted"></span>
          <button id="subscriptionSave" class="primary" type="submit">Сохранить настройки</button>
        </div>
      </form>`;

    const form = document.querySelector("#subscriptionForm");
    const saveButton = document.querySelector("#subscriptionSave");
    const saveStatus = document.querySelector("#subscriptionSaveStatus");

    try {
      const data = await request("/api/subscription-settings");
      populate(data);
    } catch (error) {
      content.innerHTML = `<div class="empty"><strong>Не удалось загрузить настройки подписки</strong><p></p></div>`;
      const paragraph = content.querySelector("p");
      if (paragraph) paragraph.textContent = error.message;
      notify(error.message, true);
      return;
    }

    document.querySelector("#subscriptionDemoEnabled")?.addEventListener("change", () => {
      const preview = {
        monthly_price_sol: document.querySelector("#subscriptionSol").value,
        monthly_price_usdt: document.querySelector("#subscriptionUsdt").value,
        free_demo_enabled: document.querySelector("#subscriptionDemoEnabled").checked,
        demo_days: Number(document.querySelector("#subscriptionDemoDays").value || 30),
        solana_recipient_wallet: document.querySelector("#subscriptionWallet").value,
      };
      setModeSummary(preview);
    });

    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      saveButton.disabled = true;
      saveStatus.textContent = "Сохраняем…";

      const payload = {
        monthly_price_sol: document.querySelector("#subscriptionSol").value || "0",
        monthly_price_usdt: document.querySelector("#subscriptionUsdt").value || "0",
        free_demo_enabled: document.querySelector("#subscriptionDemoEnabled").checked,
        demo_days: Number(document.querySelector("#subscriptionDemoDays").value),
        solana_recipient_wallet: document.querySelector("#subscriptionWallet").value.trim(),
      };

      try {
        const updated = await request("/api/subscription-settings", {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        populate(updated);
        saveStatus.textContent = "Сохранено";
        notify("Настройки Mini App сохранены");
      } catch (error) {
        saveStatus.textContent = "Ошибка сохранения";
        notify(error.message, true);
      } finally {
        saveButton.disabled = false;
      }
    });
  }

  nav.addEventListener("click", (event) => {
    event.preventDefault();
    void render();
  });

  navigation.addEventListener("click", (event) => {
    if (event.target.closest("[data-view]")) active = false;
  });

  refreshButton.addEventListener(
    "click",
    (event) => {
      if (!active) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void render();
    },
    true,
  );
})();
