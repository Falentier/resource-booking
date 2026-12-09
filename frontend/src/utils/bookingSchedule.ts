import type { Availability, Booking, Interval, Resource } from '../api';

const bangkok = 'Asia/Bangkok';
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: bangkok, dateStyle: 'short' });
const dateLabel = new Intl.DateTimeFormat('en-GB', { timeZone: bangkok, dateStyle: 'full' });
const timeLabel = new Intl.DateTimeFormat('en-GB', { timeZone: bangkok, timeStyle: 'short' });
const order = ['Large Meeting Room', 'Medium Meeting Room', 'Projector A', 'Projector 2B'];

export const hours = Array.from({ length: 9 }, (_, index) => index + 9);
export const bookingDay = (date: Date = new Date()) => calendar.format(date);
export const atHour = (day: string, hour: number) => `${day}T${String(hour).padStart(2, '0')}:00:00+07:00`;
export const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
export const formatDay = (day: string) => dateLabel.format(new Date(atHour(day, 12)));
export const intervalLabel = (interval: Interval) =>
  `${timeLabel.format(new Date(interval.starts_at))}–${timeLabel.format(new Date(interval.ends_at))}`;

export function dateOptions(now = new Date()) {
  const first = new Date(atHour(bookingDay(now), 12));
  return Array.from({ length: 8 }, (_, offset) => {
    const date = new Date(first.getTime() + offset * 86_400_000);
    const day = bookingDay(date);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    return { day, weekend: weekday === 0 || weekday === 6 };
  });
}

export function resourceName(resource: Resource, catalog: Resource[]) {
  return resource.name === 'Projector' && !catalog.some((item) => item.name.toLowerCase() === 'projector a')
    ? 'Projector A' : resource.name;
}

export function bookingResourceName(booking: Pick<Booking, 'resource_id' | 'resource_name'>, resources: Resource[]) {
  const resource = resources.find((item) => item.id === booking.resource_id);
  return resource ? resourceName(resource, resources) : booking.resource_name ?? `Resource #${booking.resource_id}`;
}

export function bookableResources(resources: Resource[]) {
  const preferred = order.flatMap((name) => {
    const match = resources.find((resource) => resourceName(resource, resources).toLowerCase() === name.toLowerCase());
    return match ? [match] : [];
  });
  const listed = new Set(preferred.map((resource) => resource.id));
  return [...preferred, ...resources.filter((resource) => resource.kind === 'equipment' && !listed.has(resource.id))];
}

const stamp = (value: string) => Date.parse(value);
export type SlotState = 'available' | 'booked' | 'unavailable';

export function slotState(schedule: Availability, hour: number, booking?: Pick<Booking, 'resource_id' | 'starts_at' | 'ends_at'>, now = Date.now()): SlotState {
  const start = stamp(atHour(schedule.date, hour));
  const end = stamp(atHour(schedule.date, hour + 1));
  const busy = schedule.busy.some((interval) => {
    const from = stamp(interval.starts_at);
    const to = stamp(interval.ends_at);
    const isOwnSlot = booking?.resource_id === schedule.resource_id &&
      stamp(booking.starts_at) === from && stamp(booking.ends_at) === to;
    return !isOwnSlot && start < to && end > from;
  });
  if (busy) return 'booked';
  if (!schedule.hours || start <= now ||
      start < stamp(schedule.hours.starts_at) || end > stamp(schedule.hours.ends_at)) return 'unavailable';
  const visible = booking?.resource_id === schedule.resource_id
    ? [...schedule.available, booking].sort((a, b) => stamp(a.starts_at) - stamp(b.starts_at))
    : schedule.available;
  let covered = start;
  for (const interval of visible) {
    if (stamp(interval.starts_at) > covered) break;
    covered = Math.max(covered, stamp(interval.ends_at));
    if (covered >= end) return 'available';
  }
  return 'unavailable';
}
