/** Same rule as the DB: case-insensitive substring of `displayName#tagLine`. */
export function playerMatches(query: string, displayName: string, tagLine: string | null): boolean {
  return `${displayName}#${tagLine ?? ''}`.toLowerCase().includes(query.toLowerCase());
}
