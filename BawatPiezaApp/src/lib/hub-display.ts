export function formatHubDisplayName(hubId: string | null | undefined): string {
  return hubId?.trim() ? "BP_Hub1" : "Hub unavailable";
}
