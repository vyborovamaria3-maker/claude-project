import type { ReactNode } from "react";
import AnalysisRuntime from "./AnalysisRuntime";

export const dynamic = "force-dynamic";

// Keep the same server-only on-demand feature flag as the legacy /social
// route. A single client page provides its own six internal modes.
export default function TradeAnalysisLayout({ children }: { children: ReactNode }) {
  return (
    <AnalysisRuntime requestOnly={process.env.INTELLIGENCE_AI_ON_DEMAND_ENABLED === "true"}>
      <div translate="no" className="space-y-5 notranslate" data-tag="trade.analysis.layout">{children}</div>
    </AnalysisRuntime>
  );
}
