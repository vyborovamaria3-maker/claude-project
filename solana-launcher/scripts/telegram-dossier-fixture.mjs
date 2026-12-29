// Synthetic offline fixture only. Never imported by the application.
export function telegramDossierFixture(mint){
 const asOf="2026-12-29T12:00:00Z",at="2026-12-29T10:00:00Z",priorAt="2026-12-29T10:00:00Z";
 const one={url:"https://t.me/fixture_alpha/1",handle:"@fixture_alpha",at,explicit:true,excerpt:"Учебный пример публичного колла",editedAt:null,forwardedFrom:null};
 const two={url:"https://t.me/fixture_beta/2",handle:"@fixture_beta",at:"2026-12-29T10:05:00Z",explicit:true,excerpt:null,editedAt:null,forwardedFrom:"@fixture_alpha"};
 const three={url:"https://t.me/fixture_beta/3",handle:"@fixture_beta",at:"2026-12-29T10:07:00Z",explicit:false,excerpt:"Учебное упоминание",editedAt:null,forwardedFrom:null};
 const row=(label,samples,medianReturnPct)=>({label,eligible:12,samples,medianReturnPct,medianPeakPct:samples>=5?60:null,medianDrawdownPct:samples>=5?-20:null,positiveRate:samples>=5?.6:null,twoXRate:samples>=5?.4:null,fiveXRate:samples>=5?.1:null,confidence95:samples>=5?[.2,.8]:null});
 const cohort=(dimension,label,samples)=>({dimension,label,samples,eligible:12,medianReturnPct:samples>=5?12:null,positiveRate:samples>=5?.6:null,confidence95:samples>=5?[.2,.8]:null});
 return {version:1,mint,status:"evidence",scope:"saved_public_channel_archive",complete:false,asOf,
 coverage:{posts:3,channels:2,explicitCalls:2,historyTruncated:false,postTruncated:false,reason:"Только учебная выборка."},
 token:{firstMentionAt:at,firstCallAt:at,firstChannel:"@fixture_alpha",independentEstimate:null,coordinationRisk:null,narratives:[{label:"AI / технология",posts:1,channels:1,evidence:[one.url]}],summary:["Учебный факт: один публичный колл предшествовал другому."],limitations:["Только наблюдаемая выборка."]},
 posts:[one,two,three],edges:[{from:"@fixture_alpha",to:"@fixture_beta",kind:"forward_observed",minutes:5,similarity:null,evidence:[two.url]}],
 channels:[{handle:"@fixture_alpha",label:"@fixture_alpha",role:"first_observed",firstAt:at,firstCallAt:at,mentions:1,explicitCalls:1,evidence:[one],history:{asOf:priorAt,uniqueMints:12,evaluated:8,pending:4,wins:3,rugs:2,winThenRug:1,winRate:3/8,rugRate:2/8,first:3,top3:8,medianLeadMinutes:12,originalityKnown:8,forwarded:2,
 windows:[row("5m",7,8),row("15m",7,10),row("1h",6,12),row("4h",6,15),row("24h",6,18),row("72h",2,null)],
 calls:[{mint:"So11111111111111111111111111111111111111112",at:"2026-12-01T10:00:00Z",url:"https://t.me/fixture_alpha/99",outcome:"win",return24hPct:25}],callsTruncated:true,
 cohorts:[cohort("period","7d",2),cohort("period","30d",6),cohort("period","90d",6),cohort("weekday","Пн",5),cohort("utc_hour","06–11",5),cohort("market_cap","< $50k",5),cohort("narrative","AI / технология",5)],
 entry:{marketCapMedianUsd:23000,liquidityMedianUsd:null,tokenAgeMedianMinutes:null,timeTo2xMedianMinutes:null,timeToDrawdownMedianMinutes:null},
 alpha:{status:"unavailable",reason:"Нет сопоставимой группы.",medianExcessPct:null},
 integrity:{editedObserved:1,deletedObserved:null,warningObserved:2},
 connections:{status:"unavailable",items:[],reason:"Нет подтверждённой связи с кошельком."},limitations:["Учебные значения, не реальная доходность."]},conclusion:["Ранний наблюдаемый колл."],limitations:[]},
 {handle:"@fixture_beta",label:"@fixture_beta",role:"later_observed",firstAt:two.at,firstCallAt:two.at,mentions:2,explicitCalls:1,evidence:[two,three],history:null,conclusion:[],limitations:["Нет исторической выборки."]}]};
}
export function emptyTelegramDossier(mint,status="empty"){
 return {version:1,mint,status,scope:"saved_public_channel_archive",complete:false,asOf:null,coverage:{posts:0,channels:0,explicitCalls:0,historyTruncated:false,postTruncated:false,reason:"Ограниченный источник."},
 token:{firstMentionAt:null,firstCallAt:null,firstChannel:null,independentEstimate:null,coordinationRisk:null,narratives:[],summary:[],limitations:[]},channels:[],edges:[],posts:[]};
}
