// Standalone, offline document. Only validated public identifiers and aggregates.
const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const short = addr => escape(addr.slice(0,6)+"…"+addr.slice(-5));
const fmt = n => n == null ? "—" : new Intl.NumberFormat("ru-RU",{maximumSignificantDigits:6}).format(n);
const pct = n => n == null ? "—" : fmt(n)+"%";
const utc = t => t == null ? "—" : new Date(t*1000).toISOString().replace("T"," ").slice(0,19)+" UTC";
const id = a => a ? "<code>"+escape(a)+"</code>" : "—";
const metric = (label,value) => "<div><small>"+label+"</small><strong>"+value+"</strong></div>";
const transfer = t => `<li>${utc(t.at)} · ${t.asset==="SOL"?"SOL":"токен"}
  <small>Отправитель</small>${id(t.from)}<small>Получатель</small>${id(t.to)}
  <small>Подпись транзакции</small>${id(t.signature)}</li>`;
const sale = s => s ? `<p>Продано токенов · ${fmt(s.tokens)}<br>Первая видимая продажа · ${utc(s.firstAt)}</p>${id(s.firstSignature)}`
  : "<p>В этом окне продажи не обнаружены либо нет данных.</p>";

function buyer(b) {
  const reasons=[];
  if (b.directTransferCount) reasons.push("перевод от создателя");
  if (b.sharedTransferCount) reasons.push("общий отправитель SOL");
  if (b.priorMints.length) reasons.push("повторные покупки на других запусках");
  return `<details><summary><span class="who">${short(b.wallet)}</span> · +${fmt(b.delaySeconds)} с
    <b>${pct(b.observedBuySharePct)}</b>
    <small>${b.review?'<em>К проверке</em> ':""}${reasons.join(" · ")||"Связи по доступным данным не установлены"}</small>
    <meter min="0" max="100" value="${escape(b.observedBuySharePct)}"></meter></summary>
    <div class="body"><small>Адрес</small>${id(b.wallet)}
    <p>Куплено токенов · ${fmt(b.earlyBuyTokens)}<br>Первая видимая покупка · ${utc(b.firstBuyAt)}</p>
    ${id(b.firstBuySignature)}${sale(b.laterSales)}
    ${b.walletProjectionCurrent?"":"<p>Актуальный разбор истории этого кошелька отсутствует.</p>"}
    ${b.priorMints.length ? "<h3>Ранее купленные токены</h3>"+b.priorMints.map(id).join("") : ""}
    ${b.directTransferCount ? "<h3>Прямые переводы · "+fmt(b.directTransferCount)+"</h3><ol>"+b.directTransfers.map(transfer).join("")+"</ol>" : ""}
    ${b.sharedTransferCount ? "<h3>Общие отправители · переводы к покупателю "+fmt(b.sharedTransferCount)+"</h3>" : ""}
    ${b.sharedSenders.map(s=>`<p>Получателей среди ранних покупателей · ${fmt(s.observedRecipients)}
      ${s.broad?" · широкий охват":""}</p><ol>${transfer(s.toCreator)}${transfer(s.toBuyer)}</ol>`).join("")}
    </div></details>`;
}

export function walletHtml(r) {
  const {observed:o,creator:c,window:w,coverage}=r;
  const anchor={stored_creation:"Создание по данным базы",first_observed_buy:"Первая видимая покупка",missing:"Нет точки отсчёта"};
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Кошельки · POTAPoff</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101821;color:#edf5fe;font:16px/1.5 system-ui,sans-serif}
main{max-width:780px;margin:auto;padding:28px 16px 52px}header{color:#7ae6c3;font-weight:700;letter-spacing:.09em}
h1,h2,h3,p{margin:.55em 0}h1{font-size:clamp(26px,5vw,38px)}h2{font-size:20px;margin-top:28px}h3{font-size:16px}
small,footer{display:block;color:#afc3d6;font-size:14px}code{display:block;overflow-wrap:anywhere;color:#b7e0fb;font:14px/1.5 monospace;user-select:all}
section,details,.grid>div{background:#192634;border:1px solid #304155;border-radius:14px;margin:8px 0}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:20px 0}.grid>div{margin:0;min-width:0}
section,summary,.body,.grid>div{padding:14px}strong{display:block;font-size:23px;font-variant-numeric:tabular-nums}
summary{cursor:pointer}summary small{margin:8px 0}b{float:right;color:#7ae6c3}em{color:#ffcd82;font-style:normal;font-weight:650}
meter{display:block;width:100%;height:10px;accent-color:#7ae6c3}ol{padding-left:20px}li{margin-bottom:16px}
footer{margin-top:24px}.body{border-top:1px solid #304155}.who{font-family:monospace}
</style></head><body><main>
<header>POTAPoff · SOLANA</header><h1>Кошельки на старте</h1>${id(r.tokenId)}
<p>${anchor[w.anchor]} · ${utc(w.start)}</p>
${w.launchTimeConflict?"<em>Время создания противоречит первой покупке.</em>":""}
<div class="grid">${metric("Покупателей за 5 мин",fmt(o.buyerCount))}
${metric("Доля пяти крупнейших",pct(o.topFiveBuySharePct))}
${metric("Адресов к проверке",fmt(o.reviewCount))}
${metric("Их доля покупок",pct(o.reviewBuySharePct))}</div>
<small>Доли рассчитаны по объёму видимых покупок в токенах. История может быть неполной.</small>
${w.followElapsed===false?"<em>24 часа с начала окна ещё не прошли.</em>":""}
<h2>Создатель по данным базы</h2><section>
${c.status==="conflict"?"<em>Источники расходятся. Привязка отключена.</em>":id(c.address)}
<p>Куплено за первые 5 минут · ${fmt(c.earlyBuyTokens)}<br>Прежних запусков в сравнении · ${fmt(c.priorLaunchesExamined)}</p>
${sale(c.observedSales)}</section>
<h2>Ранние покупатели</h2>
<small>Актуальные данные по кошелькам · ${fmt(coverage.buyerProjectionsCurrent)} из ${fmt(o.buyerProfiles)}.
Раскройте адрес для просмотра сделок и переводов.</small>
${r.buyers.map(buyer).join("")||"<p>Доступных профилей нет.</p>"}
${r.buyersTruncated?"<small>Показана часть списка. Итоги охватывают всю выборку.</small>":""}
${r.fundingGroups.length ? "<h2>Общие отправители SOL</h2>"+r.fundingGroups.map(g=>
  `<details><summary>${short(g.sender)} · получателей ${fmt(g.recipientCount)}</summary>
    <div class="body"><small>Отправитель</small>${id(g.sender)}<small>Получатели в списке</small>${g.members.map(id).join("")}</div></details>`).join("") : ""}
<footer>Срез · ${escape(r.generatedAt)}. Продажи учитываются в пределах первых 24 часов. В карточке показаны до пяти примеров каждого типа переводов. Совпадение отправителя или времени покупки не доказывает общее владение или инсайдерство.</footer>
</main></body></html>`;
}
