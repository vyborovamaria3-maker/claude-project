"use client";
import {Component, type ReactNode} from "react";

/** An optional source/card failure must not discard the entire analysis screen. */
export default class AnalysisPanelBoundary extends Component<{label: string; children: ReactNode}, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError() { return {failed: true}; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <section role="alert" data-tag="trade.analysis.panel-unavailable" className="rounded-xl border border-amber-500/30 p-4 text-sm text-content-muted">
      <strong className="text-content">{this.props.label}</strong>
      <p className="mt-1">Данные этого раздела временно недоступны. Это не означает нулевой результат. Другие разделы продолжают работать.</p>
    </section>;
  }
}
