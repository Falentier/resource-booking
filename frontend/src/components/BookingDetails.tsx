import type { Interval } from '../api';
import { bookingDay, formatDay, intervalLabel } from '../utils/bookingSchedule';

export const approvalHint = 'The slot stays available until an admin approves your request.';

export function BookingDetails({ resource, slot }: { resource: string; slot: Interval & { reason?: string | null } }) {
  return <dl className="booking-details">
    <div><dt>Resource</dt><dd>{resource}</dd></div>
    <div><dt>Date</dt><dd>{formatDay(bookingDay(new Date(slot.starts_at)))}</dd></div>
    <div><dt>Time</dt><dd>{intervalLabel(slot)} ICT (UTC+7)</dd></div>
    {slot.reason && <div><dt>Reason</dt><dd className="booking-reason">{slot.reason}</dd></div>}
  </dl>;
}
