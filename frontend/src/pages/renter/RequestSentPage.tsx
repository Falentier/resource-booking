import type { Booking, Resource } from '../../api';
import { approvalHint } from '../../components/BookingDetails';
import { bookingDay, bookingResourceName, formatDay, intervalLabel } from '../../utils/bookingSchedule';

export function RequestSentPage({ booking, resources, onViewBookings, onBookAnother }: {
  booking: Booking;
  resources: Resource[];
  onViewBookings: () => void;
  onBookAnother: () => void;
}) {
  return <>
    <h1>Request sent</h1>
    <p className="intro">You can track approval in My Bookings.</p>
    <section className="card request-receipt" aria-label="Booking request sent">
      <span className="badge requested">Requested</span>
      <h2>{bookingResourceName(booking, resources)}</h2>
      <p>{formatDay(bookingDay(new Date(booking.starts_at)))} · {intervalLabel(booking)} ICT (UTC+7) · BK-{booking.id}</p>
      {booking.reason && <p className="booking-reason"><strong>Reason</strong> {booking.reason}</p>}
      <div className="booking-feedback"><strong>Awaiting admin approval</strong><p>{approvalHint}</p></div>
      <div className="actions">
        <button className="primary" onClick={onViewBookings}>View My Bookings</button>
        <button onClick={onBookAnother}>Book another resource</button>
      </div>
    </section>
  </>;
}
