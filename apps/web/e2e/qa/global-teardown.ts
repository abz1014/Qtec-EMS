export default async function globalTeardown() {
  const { mergeReports } = await import('./report');
  mergeReports();
}
