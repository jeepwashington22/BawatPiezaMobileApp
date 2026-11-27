import { apiFetch } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import type {
  AllocationPriority,
  AllocationRequest,
  AllocationSummary,
} from './types';

const ENDPOINT = '/api/v1/system-allocation/calculate';
const ACCESS_ENDPOINT = '/api/v1/system-allocation';

export type AllocationAccessStatus =
  | 'not_requested'
  | 'pending'
  | 'approved'
  | 'rejected';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAllocationPriority(value: unknown): value is AllocationPriority {
  return value === 'high' || value === 'low';
}

export function isAllocationSummary(value: unknown): value is AllocationSummary {
  if (
    !isRecord(value) ||
    !isRecord(value.battery) ||
    !isRecord(value.budgets) ||
    !Array.isArray(value.rooms) ||
    value.rooms.length === 0
  ) {
    return false;
  }

  const battery = value.battery;
  const batteryNumberFields = [
    'voltage',
    'capacityAh',
    'totalWh',
    'usableWh',
    'availableNowWh',
    'runtimeBudgetWh',
    'reservedSafeZoneWh',
    'maxDepthOfDischarge',
    'inverterEfficiency',
    'initialSocPercent',
    'runtimeBasisSocPercent',
    'finalProjectedSocPercent',
  ];
  if (
    batteryNumberFields.some(
      (field) =>
        typeof battery[field] !== 'number' ||
        !Number.isFinite(battery[field]),
    ) ||
    typeof battery.isTheoreticalEstimate !== 'boolean'
  ) {
    return false;
  }

  const budgets = value.budgets;
  const budgetNumberFields = [
    'highWeightPercent',
    'lowWeightPercent',
    'E_high',
    'E_low',
    'totalAllocatedWh',
  ];
  if (
    budgetNumberFields.some(
      (field) =>
        typeof budgets[field] !== 'number' ||
        !Number.isFinite(budgets[field]),
    ) ||
    !value.rooms.every(
      (room) =>
        isRecord(room) &&
        typeof room.channel === 'number' &&
        Number.isInteger(room.channel) &&
        typeof room.roomName === 'string' &&
        typeof room.watts === 'number' &&
        Number.isFinite(room.watts) &&
        room.watts > 0 &&
        isAllocationPriority(room.priority) &&
        typeof room.startDate === 'string' &&
        typeof room.startTime === 'string' &&
        typeof room.energyWh === 'number' &&
        Number.isFinite(room.energyWh) &&
        typeof room.runtimeHours === 'number' &&
        Number.isFinite(room.runtimeHours) &&
        typeof room.runtimeHHMM === 'string' &&
        typeof room.startAt === 'string' &&
        Number.isFinite(Date.parse(room.startAt)) &&
        typeof room.shutoffAt === 'string' &&
        Number.isFinite(Date.parse(room.shutoffAt)),
    )
  ) {
    return false;
  }

  if (value.concurrentPhases !== undefined) {
    if (!isRecord(value.concurrentPhases)) return false;
    const phases = value.concurrentPhases;
    const phaseNumberFields = [
      'lowRuntimeHours',
      'highTotalHours',
      'concurrentHours',
      'highSoloHours',
      'highEnergyUsedConcurrentWh',
      'highEnergyRemainingWh',
    ];
    if (
      typeof phases.lowShutoffTime !== 'string' ||
      typeof phases.highShutoffTime !== 'string' ||
      phaseNumberFields.some(
        (field) =>
          typeof phases[field] !== 'number' ||
          !Number.isFinite(phases[field]),
      )
    ) {
      return false;
    }
  }
  return true;
}

async function requestAllocationApi(
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    throw new Error(`Could not verify the signed-in session: ${error.message}`);
  }
  const accessToken = data.session?.access_token;
  if (!accessToken) {
    throw new Error('Sign in before calculating a system allocation.');
  }

  const response = await apiFetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const responseBody: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      isRecord(responseBody) && typeof responseBody.error === 'string'
        ? responseBody.error
        : `System allocation request failed with HTTP ${response.status}.`;
    throw new Error(message);
  }
  if (!isRecord(responseBody)) {
    throw new Error('The system allocation service returned an invalid response.');
  }
  return responseBody;
}

function isAccessStatus(value: unknown): value is AllocationAccessStatus {
  return (
    value === 'not_requested' ||
    value === 'pending' ||
    value === 'approved' ||
    value === 'rejected'
  );
}

export async function getSystemAllocationAccess(
  hubId: string,
): Promise<{ isOwner: boolean; status: AllocationAccessStatus }> {
  const response = await requestAllocationApi(
    `${ACCESS_ENDPOINT}/access?hubId=${encodeURIComponent(hubId)}`,
  );
  if (
    typeof response.isOwner !== 'boolean' ||
    !isAccessStatus(response.status)
  ) {
    throw new Error('The system allocation service returned an invalid access status.');
  }
  return { isOwner: response.isOwner, status: response.status };
}

export async function requestSystemAllocationAccess(
  hubId: string,
): Promise<AllocationAccessStatus> {
  const response = await requestAllocationApi(
    `${ACCESS_ENDPOINT}/access-request`,
    'POST',
    { hubId },
  );
  if (!isAccessStatus(response.status)) {
    throw new Error('The system allocation service returned an invalid request status.');
  }
  return response.status;
}

export async function decideSystemAllocationAccessRequest(
  hubId: string,
  requestId: string,
  decision: 'approve' | 'reject' | 'revoke',
): Promise<void> {
  const response = await requestAllocationApi(
    `${ACCESS_ENDPOINT}/access-requests/${encodeURIComponent(requestId)}/decision`,
    'POST',
    { hubId, decision },
  );
  if (response.decision !== decision) {
    throw new Error('The system allocation service did not confirm the decision.');
  }
}

export async function requestSystemAllocation(
  allocation: AllocationRequest,
): Promise<AllocationSummary> {
  const response = await requestAllocationApi(
    ENDPOINT,
    'POST',
    allocation,
  );
  if (!isAllocationSummary(response.summary)) {
    throw new Error('The backend returned an invalid system allocation summary.');
  }
  return response.summary;
}
