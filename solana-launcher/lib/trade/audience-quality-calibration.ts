/**
 * Offline calibration evaluator for Audience Quality Score (AQS).
 *
 * AQS is a heuristic score, not a probability. This evaluator checks whether
 * score / 100 agrees with independently labelled organic-audience share on
 * point-in-time profile snapshots. It never manufactures labels or trains a
 * calibration transform from the same observations it evaluates.
 */

export interface AQSCalibrationObservation {
  score: number;
  totalFollowers: number;
  observedOrganicFollowers: number;
  /** Snapshot timestamp; retained so callers can enforce chronological splits. */
  observedAt: string;
  /** Label source or adjudication reference. Required for auditability. */
  labelSource: string;
}

export interface AQSCalibrationBin {
  lowerBound: number;
  upperBound: number;
  count: number;
  meanPredictedShare: number;
  meanObservedShare: number;
  meanAbsoluteError: number;
}

export interface AQSCalibrationReport {
  status: "insufficient_sample" | "evaluated";
  sampleCount: number;
  minimumSampleCount: number;
  meanAbsoluteError: number | null;
  meanBias: number | null;
  brierScore: number | null;
  expectedCalibrationError: number | null;
  bins: AQSCalibrationBin[];
  excludedCount: number;
  limitations: string[];
}

const DEFAULT_MINIMUM_SAMPLE_COUNT = 30;
const DEFAULT_BIN_COUNT = 10;

function finite(value: number): boolean {
  return Number.isFinite(value);
}

/**
 * Evaluate AQS against independent observed organic-follower labels.
 * Invalid, impossible, undated, or unauditable observations are excluded.
 */
export function evaluateAQSCalibration(
  observations: AQSCalibrationObservation[],
  options: { minimumSampleCount?: number; binCount?: number } = {},
): AQSCalibrationReport {
  const minimumSampleCount = Math.max(
    2,
    Math.floor(options.minimumSampleCount ?? DEFAULT_MINIMUM_SAMPLE_COUNT),
  );
  const binCount = Math.max(2, Math.min(20, Math.floor(options.binCount ?? DEFAULT_BIN_COUNT)));

  const valid = observations.filter((item) =>
    finite(item.score) &&
    item.score >= 0 &&
    item.score <= 100 &&
    finite(item.totalFollowers) &&
    item.totalFollowers > 0 &&
    finite(item.observedOrganicFollowers) &&
    item.observedOrganicFollowers >= 0 &&
    item.observedOrganicFollowers <= item.totalFollowers &&
    typeof item.observedAt === "string" &&
    Number.isFinite(Date.parse(item.observedAt)) &&
    typeof item.labelSource === "string" &&
    item.labelSource.trim().length > 0
  );

  const excludedCount = observations.length - valid.length;
  const emptyBins = (): AQSCalibrationBin[] =>
    Array.from({ length: binCount }, (_, index) => ({
      lowerBound: index / binCount,
      upperBound: (index + 1) / binCount,
      count: 0,
      meanPredictedShare: 0,
      meanObservedShare: 0,
      meanAbsoluteError: 0,
    }));

  if (valid.length < minimumSampleCount) {
    return {
      status: "insufficient_sample",
      sampleCount: valid.length,
      minimumSampleCount,
      meanAbsoluteError: null,
      meanBias: null,
      brierScore: null,
      expectedCalibrationError: null,
      bins: emptyBins(),
      excludedCount,
      limitations: [
        "No calibration claim is made below the minimum independent labelled sample.",
        "AQS remains a heuristic score, not a verified probability or follower count.",
      ],
    };
  }

  const bins = emptyBins();
  let absoluteError = 0;
  let bias = 0;
  let squaredError = 0;

  for (const item of valid) {
    const predicted = item.score / 100;
    const observed = item.observedOrganicFollowers / item.totalFollowers;
    const error = predicted - observed;
    absoluteError += Math.abs(error);
    bias += error;
    squaredError += error * error;

    const index = Math.min(binCount - 1, Math.floor(predicted * binCount));
    const bin = bins[index];
    bin.count += 1;
    bin.meanPredictedShare += predicted;
    bin.meanObservedShare += observed;
    bin.meanAbsoluteError += Math.abs(error);
  }

  let calibrationError = 0;
  for (const bin of bins) {
    if (!bin.count) continue;
    bin.meanPredictedShare /= bin.count;
    bin.meanObservedShare /= bin.count;
    bin.meanAbsoluteError /= bin.count;
    calibrationError +=
      (bin.count / valid.length) *
      Math.abs(bin.meanPredictedShare - bin.meanObservedShare);
  }

  return {
    status: "evaluated",
    sampleCount: valid.length,
    minimumSampleCount,
    meanAbsoluteError: absoluteError / valid.length,
    meanBias: bias / valid.length,
    brierScore: squaredError / valid.length,
    expectedCalibrationError: calibrationError,
    bins,
    excludedCount,
    limitations: [
      "Calibration is valid only for the population, label definition, and time period represented by these observations.",
      "Labels must be independently verified and captured at the same point in time as the AQS inputs.",
      "Use a later untouched time period for final evaluation; do not report in-sample calibration as out-of-sample performance.",
      "The organic-follower label is a proxy and must document its adjudication method and uncertainty.",
    ],
  };
}
