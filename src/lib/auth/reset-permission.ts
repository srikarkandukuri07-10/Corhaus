/**
 * Who may create a reset code for whom. Shared by the button and the API, so
 * they can't disagree. The API makes the real decision.
 */
export function canIssueResetCode(issuerRole: string, target: "developer" | "staff" | "member"): boolean {
  if (target === "member") return issuerRole === "Owner" || issuerRole === "Manager";
  return target === "staff" && issuerRole === "Owner";
}
