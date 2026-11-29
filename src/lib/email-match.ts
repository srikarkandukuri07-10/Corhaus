/**
 * Makes an email safe for .ilike(). Without this, "_" and "%" are wildcards
 * and can match another person's address.
 */
export function emailPattern(email: string): string {
  return email.trim().replace(/[\\%_]/g, "\\$&");
}
