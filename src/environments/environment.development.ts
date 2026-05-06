export const environment = {
  production: false,
  mvrApi: {
    baseUrl: 'https://lossrun.uat.falconsystem.com/api/form/v1',
    tokenUser: {
      user_id: 2,
      email: 'test@falcon.com',
    },
    callbackUrl: 'http://127.0.0.1:8000/form/local-callback-webhook/',
    includeBbox: true,
    includeHighlightedPdf: false,
    pollIntervalMs: 8000,
    pollTimeoutMs: 1200000,
  },
};
