import { describe, expect, it } from "vitest";
import { evaluateAQSCalibration, type AQSCalibrationObservation } from "./audience-quality-calibration";

function observation(score: number, share: number): AQSCalibrationObservation {
  return {
    score,
    totalFollowers: 10_000,
    observedOrganicFollowers: 10_000 * share,
    observedAt: "2026-10-01T12:00:00.000Z",
    labelSource: "independent_manual_audit_v1",
  };
}

describe("evaluateAQSCalibration", () => {
  it("refuses to claim calibration on a small labelled sample", () => {
    const report = evaluateAQSCalibration(
      Array.from({ length: 10 }, () => observation(80, 0.8)),
    );
    expect(report.status).toBe("insufficient_sample");
    expect(report.sampleCount).toBe(10);
    expect(report.meanAbsoluteError).toBeNull();
    expect(report.expectedCalibrationError).toBeNull();
  });

  it("reports error metrics and calibration bins for a sufficient sample", () => {
    const rows = [
      ...Array.from({ length: 15 }, () => observation(80, 0.8)),
      ...Array.from({ length: 15 }, () => observation(20, 0.3)),
    ];
    const report = evaluateAQSCalibration(rows);
    expect(report.status).toBe("evaluated");
    expect(report.sampleCount).toBe(30);
    expect(report.meanAbsoluteError).toBeCloseTo(0.05, 8);
    expect(report.meanBias).toBeCloseTo(-0.05, 8);
    expect(report.brierScore).toBeCloseTo(0.005, 8);
    expect(report.expectedCalibrationError).toBeCloseTo(0.05, 8);
    expect(report.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(30);
  });

  it("excludes invalid, impossible, and unauditable labels", () => {
    const rows: AQSCalibrationObservation[] = [
      observation(50, 0.5),
      { ...observation(120, 0.5) },
      { ...observation(50, 1.2) },
      { ...observation(50, 0.5), labelSource: " " },
      { ...observation(50, 0.5), observedAt: "not-a-date" },
    ];
    const report = evaluateAQSCalibration(rows, { minimumSampleCount: 2 });
    expect(report.status).toBe("insufficient_sample");
    expect(report.sampleCount).toBe(1);
    expect(report.excludedCount).toBe(4);
  });

  it("places a score of 100 in the final bin without overflowing", () => {
    const rows = Array.from({ length: 30 }, () => observation(100, 1));
    const report = evaluateAQSCalibration(rows);
    expect(report.status).toBe("evaluated");
    expect(report.bins[9].count).toBe(30);
    expect(report.expectedCalibrationError).toBe(0);
  });

  it("handles empty input honestly", () => {
    const report = evaluateAQSCalibration([]);
    expect(report.status).toBe("insufficient_sample");
    expect(report.sampleCount).toBe(0);
    expect(report.excludedCount).toBe(0);
  });
});
