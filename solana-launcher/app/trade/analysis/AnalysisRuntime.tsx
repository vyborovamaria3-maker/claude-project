"use client";
import { createContext, useContext, type ReactNode } from "react";

// Safe default means no background AI calls even outside the server layout.
const RequestOnly = createContext(true);
export function useAnalysisRequestOnly() { return useContext(RequestOnly); }
export default function AnalysisRuntime({ requestOnly, children }: { requestOnly: boolean; children: ReactNode }) {
  return <RequestOnly.Provider value={requestOnly}>{children}</RequestOnly.Provider>;
}
