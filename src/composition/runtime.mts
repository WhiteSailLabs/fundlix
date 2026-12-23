import { createRuntime } from '../runtime/driver.mts';

export const { run, submitRun, confirmScheduledRun, materializeScheduledRun } = createRuntime({
  loadMeteredPolicy: async () => ({
    ...(await import('../research-project/control-policy.mts')),
    finalizeFilingAnswer: async (input) =>
      (await import('../research-project/filing-answer-finalizer.mts')).finalizeFilingAnswer(input)
  }),
  loadSuppliedChartGuidance: async () =>
    (await import('../finance/chart/input-guidance.mts')).INPUT_CHART_GUIDANCE
});
export {
  cancelRuntimeCheckpoint,
  projectModelReservation,
  validateGatewayOutcomeCheckpoint,
  validateRuntimeCheckpoint
} from '../runtime/driver.mts';
