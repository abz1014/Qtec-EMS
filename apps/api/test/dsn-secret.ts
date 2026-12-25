/**
 * Takes the password out of a database URL, so the URL may be given to a child process as an argument
 * (arguments are visible in the process list). Hand the password to the child in its environment.
 */
export function splitPassword(dsn: string): { dsn: string; password?: string } {
  const u = new URL(dsn);
  const password = u.searchParams.get('password') ?? (decodeURIComponent(u.password) || undefined);
  u.password = '';
  u.searchParams.delete('password');
  return { dsn: u.toString(), password };
}
