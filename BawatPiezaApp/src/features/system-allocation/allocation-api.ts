import { apiFetch } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import type {
  AllocationPriority,
  AllocationRequest,
  AllocationSummary,
} from './types';

const ENDPOINT = '/api/v1/system-allocation/calculate';
const ACCESS_ENDPOINT = '/api/v1/system-allocation';
const WEEKLY_SCHEDULE_ENDPOINT = `${ACCESS_ENDPOINT}/weekly-schedule`;
const WEEKLY_SCHEDULE_STATUS_ENDPOINT = `${WEEKLY_SCHEDULE_ENDPOINT}/status`;

export type AdvancedWeeklyRoomSchedule = {
  channel: number;
  roomName: string;
  weekdays: number[];
  startTime: string;
  endTime: string;
};

export type AdvancedWeeklySchedule = {
  version: 1;
  enabled: boolean;
  activeNow: boolean;
  stopping: boolean;
  timeZone: string;
  startDate: string | null;
  endDate: string | null;
  rooms: AdvancedWeeklyRoomSchedule[];
};

export type AdvancedWeeklyScheduleStatus = Pick<
  AdvancedWeeklySchedule,
  'enabled' | 'activeNow' | 'stopping'
> & {
  activeChannels: number[] | null;
};

export type AllocationAccessStatus =
  | 'not_requested'
  | 'pending'
  | 'approved'
  | 'rejected';

export type AllocationType = 'system' | 'schedule';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAllocationPriority(value: unknown): value is AllocationPriority {
  return value === 'high' || value === 'low';
}

function isScheduleDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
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
  cacheTtlMs?: number,
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    throw new Error(`Could not verify the signed-in session: ${error.message}`);
  }
  const accessToken = data.session?.access_token;
  if (!accessToken) {
    throw new Error('Sign in before managing system allocation.');
  }

  const response = await apiFetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    ...(cacheTtlMs !== undefined ? { cacheTtlMs } : {}),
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

function isAdvancedWeeklySchedule(value: unknown): value is AdvancedWeeklySchedule {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.enabled !== 'boolean' ||
    typeof value.activeNow !== 'boolean' ||
    typeof value.stopping !== 'boolean' ||
    typeof value.timeZone !== 'string' ||
    !value.timeZone ||
    (value.startDate !== null && !isScheduleDate(value.startDate)) ||
    (value.endDate !== null && !isScheduleDate(value.endDate)) ||
    ((value.startDate === null) !== (value.endDate === null)) ||
    (typeof value.startDate === 'string' &&
      typeof value.endDate === 'string' &&
      value.startDate > value.endDate) ||
    !Array.isArray(value.rooms)
  ) {
    return false;
  }
  const channels = new Set<number>();
  return value.rooms.every((room) => {
    if (
      !isRecord(room) ||
      typeof room.channel !== 'number' ||
      !Number.isInteger(room.channel) ||
      room.channel < 1 ||
      room.channel > 8 ||
      typeof room.roomName !== 'string' ||
      !room.roomName.trim() ||
      !Array.isArray(room.weekdays) ||
      !room.weekdays.every(
        (day) => typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= 7,
      ) ||
      new Set(room.weekdays).size !== room.weekdays.length ||
      typeof room.startTime !== 'string' ||
      !/^([01]\d|2[0-3]):([0-5]\d)$/.test(room.startTime) ||
      typeof room.endTime !== 'string' ||
      !/^([01]\d|2[0-3]):([0-5]\d)$/.test(room.endTime) ||
      room.startTime === room.endTime ||
      channels.has(room.channel)
    ) {
      return false;
    }
    channels.add(room.channel);
    return true;
  });
}

export async function getAdvancedWeeklySchedule(
  hubId: string,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
): Promise<AdvancedWeeklySchedule> {
  const response = await requestAllocationApi(
    `${WEEKLY_SCHEDULE_ENDPOINT}?hubId=${encodeURIComponent(hubId)}&timeZone=${encodeURIComponent(timeZone)}`,
  );
  if (!isAdvancedWeeklySchedule(response)) {
    throw new Error('The system allocation service returned an invalid weekly schedule.');
  }
  return response;
}

export async function getAdvancedWeeklyScheduleStatus(
  hubId: string,
): Promise<AdvancedWeeklyScheduleStatus> {
  const response = await requestAllocationApi(
    `${WEEKLY_SCHEDULE_STATUS_ENDPOINT}?hubId=${encodeURIComponent(hubId)}`,
  );
  const activeChannels = response.activeChannels;
  if (
    typeof response.enabled !== 'boolean' ||
    typeof response.activeNow !== 'boolean' ||
    typeof response.stopping !== 'boolean' ||
    (activeChannels !== undefined &&
      (!Array.isArray(activeChannels) ||
        !activeChannels.every(
          (channel) =>
            typeof channel === 'number' &&
            Number.isSafeInteger(channel) &&
            channel >= 1 &&
            channel <= 8,
        ) ||
        new Set(activeChannels).size !== activeChannels.length))
  ) {
    throw new Error('The system allocation service returned an invalid weekly schedule status.');
  }
  return {
    enabled: response.enabled,
    activeNow: response.activeNow,
    stopping: response.stopping,
    activeChannels: Array.isArray(activeChannels) ? activeChannels : null,
  };
}

export async function saveAdvancedWeeklySchedule(
  hubId: string,
  schedule: Omit<AdvancedWeeklySchedule, 'version' | 'activeNow' | 'stopping'>,
): Promise<AdvancedWeeklySchedule> {
  const response = await requestAllocationApi(WEEKLY_SCHEDULE_ENDPOINT, 'PUT', {
    hubId,
    ...schedule,
  });
  if (!isAdvancedWeeklySchedule(response)) {
    throw new Error('The system allocation service did not confirm the weekly schedule.');
  }
  return response;
}

export async function stopAdvancedWeeklySchedule(hubId: string): Promise<void> {
  const schedule = await getAdvancedWeeklySchedule(hubId);
  if (!schedule.enabled) return;

  await saveAdvancedWeeklySchedule(hubId, {
    enabled: false,
    timeZone: schedule.timeZone,
    startDate: schedule.startDate,
    endDate: schedule.endDate,
    rooms: schedule.rooms,
  });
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
  allocationType: AllocationType = 'system',
): Promise<{ isOwner: boolean; status: AllocationAccessStatus }> {
  const response = await requestAllocationApi(
    `${ACCESS_ENDPOINT}/access?hubId=${encodeURIComponent(hubId)}&allocationType=${allocationType}`,
    'GET',
    undefined,
    0,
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
  allocationType: AllocationType = 'system',
): Promise<AllocationAccessStatus> {
  const response = await requestAllocationApi(
    `${ACCESS_ENDPOINT}/access-request`,
    'POST',
    { hubId, allocationType },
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
  allocationType: AllocationType = 'system',
): Promise<void> {
  const response = await requestAllocationApi(
    `${ACCESS_ENDPOINT}/access-requests/${encodeURIComponent(requestId)}/decision`,
    'POST',
    { hubId, allocationType, decision },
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
