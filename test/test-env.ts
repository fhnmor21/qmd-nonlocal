export const isBunRuntime = typeof Bun !== "undefined" || !!process.versions.bun;

export const shouldSkipLlamaIntegration =
  !!process.env.CI || (isBunRuntime && !process.env.QMD_RUN_LLAMACPP_INTEGRATION);
