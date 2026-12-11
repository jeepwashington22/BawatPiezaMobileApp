export type UtilityProvider = {
  code: string;
  name: string;
  grid_type: 'ONGRID' | 'OFFGRID';
  rate_per_kwh: number;
  logo_url: string | null;
  synced_at: string;
};

export const UTILITY_PROVIDER_CHANGED_EVENT = 'bawatpieza.utility-provider-changed';

export function formatUtilityRate(rate: number | null | undefined): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return 'Rate unavailable';
  }
  return `₱${rate.toFixed(2)} / kWh`;
}
