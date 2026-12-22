export function assertSeedAllowed(nodeEnv: string | undefined): void {
  if (nodeEnv === "production") throw new Error("Sentetik seed production ortamında çalıştırılamaz.");
}
