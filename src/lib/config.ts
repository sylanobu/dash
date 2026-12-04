// API の接続先。既定は本番 Worker。ローカル検証時は EXPO_PUBLIC_API_BASE で差し替える。
export const API_BASE: string =
  (process.env.EXPO_PUBLIC_API_BASE as string | undefined) ||
  'https://muse-dash.shirakatahidenobu.workers.dev';
