/**
 * Descriptive activity baseline from equal-duration stored-event windows.
 * No collection-completeness certificate exists here: missing windows are
 * unknown, not zero, and only an observed positive count enters this baseline.
 * Do not substitute this result into validated/persisted signal scores.
 */
export const BASELINE_WINDOW_COUNT = 7;
export type ObservedActivityBaseline = {
  version: "observed-activity-baseline-v1";
  status: "observed_sample" | "insufficient" | "unavailable";
  scope: "stored_tweets_with_known_event_and_first_seen_times";
  coverage: "unknown";
  asOf: number;
  windowMs: number;
  currentCount: number | null;
  observedHistoryWindows: number;
  expectedHistoryWindows: number;
  medianCount: number | null;
  medianAbsoluteDeviation: number | null;
  ratioToMedian: number | null;
  robustDeviation: number | null;
  interpretation: "conditional_on_observed_windows_not_predictive";
};

function median(values: number[]): number {
  const sorted = [...values].sort((a,b)=>a-b);
  const middle = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[middle]! : (sorted[middle-1]!+sorted[middle]!)/2;
}

export function describeObservedBaseline(input: {
  asOf: number; windowMs: number; buckets: ReadonlyMap<number, number>; unavailable?: boolean;
}): ObservedActivityBaseline {
  if (!Number.isSafeInteger(input.asOf) || !Number.isSafeInteger(input.windowMs) || input.windowMs<=0) {
    throw new TypeError("invalid baseline window");
  }
  const positiveCount=(bucket:number)=>{
    const count=input.buckets.get(bucket);
    return typeof count==="number" && Number.isSafeInteger(count) && count>0 ? count : null;
  };
  const currentCount=input.unavailable ? null : positiveCount(0);
  const history:number[]=[];
  if (!input.unavailable) for(let i=1;i<=BASELINE_WINDOW_COUNT;i++){
    const count=positiveCount(i);
    if(count!==null) history.push(count);
  }
  const sufficient=history.length>=4 && currentCount!==null && currentCount>=5;
  const center=sufficient?median(history):null;
  const mad=center===null?null:median(history.map(count=>Math.abs(count-center)));
  return {
    version:"observed-activity-baseline-v1",
    status:input.unavailable?"unavailable":sufficient?"observed_sample":"insufficient",
    scope:"stored_tweets_with_known_event_and_first_seen_times",coverage:"unknown",
    asOf:input.asOf,windowMs:input.windowMs,currentCount,
    observedHistoryWindows:history.length,expectedHistoryWindows:BASELINE_WINDOW_COUNT,
    medianCount:center,medianAbsoluteDeviation:mad,
    ratioToMedian:center===null||currentCount===null?null:currentCount/center,
    // Zero dispersion is not evidence of infinite significance.
    robustDeviation:mad===null||mad===0||center===null||currentCount===null?null:0.67448975*(currentCount-center)/mad,
    interpretation:"conditional_on_observed_windows_not_predictive",
  };
}
