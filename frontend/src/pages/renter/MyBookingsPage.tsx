import { useEffect, useRef, useState } from 'react';
import type { Booking, Resource } from '../../api';
import { approvalHint } from '../../components/BookingDetails';
import { bookingDay, bookingResourceName, formatDay, intervalLabel } from '../../utils/bookingSchedule';

interface Props {
  bookings: Booking[];
  resources: Resource[];
  onEdit: (booking: Booking) => void;
  onCancel: (booking: Booking) => Promise<void>;
  onRefresh: () => void;
  refreshing: boolean;
  refreshError: string;
}

const statusDetails: Record<Booking['status'], string> = {
  requested: 'Requested. Awaiting admin approval.',
  confirmed: 'Confirmed. Your slot is reserved.',
  completed: 'This booking is complete.',
  cancelled: 'This booking was cancelled.',
  expired: 'This request expired before approval.',
  rejected: 'An admin rejected this booking request.',
};

function BookingProgress({ booking }: { booking: Booking }) {
  const requested = booking.status === 'requested';
  const confirmed = booking.status === 'confirmed';
  const approved = booking.approved || confirmed;
  return <div className="booking-progress">
    <ol className={`booking-steps${approved ? ' is-approved' : ''}`} aria-label="Booking approval progress">
      <li aria-current={requested ? 'step' : undefined}>
        <span>Requested</span><small>{requested ? 'Current step' : 'Done'}</small>
      </li>
      <li aria-current={confirmed ? 'step' : undefined}>
        <span>Confirmed</span><small>{confirmed ? 'Current step' : approved ? 'Done' : requested ? 'Upcoming' : 'Not reached'}</small>
      </li>
    </ol>
    <p className="booking-progress-status">{statusDetails[booking.status]}</p>
    {requested && <p>{approvalHint}</p>}
  </div>;
}

export function MyBookingsPage({ bookings, resources, onEdit, onCancel, onRefresh, refreshing, refreshError }: Props) {
  const [target, setTarget] = useState<Booking>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (target && !dialog.current?.open) dialog.current?.showModal();
  }, [target]);

  function name(booking: Booking) {
    return bookingResourceName(booking, resources);
  }

  function close() {
    dialog.current?.close();
    setTarget(undefined);
  }

  async function confirm() {
    if (!target || pending) return;
    setPending(true);
    setError('');
    try {
      await onCancel(target);
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(false);
    }
  }

  const active = bookings.filter((booking) => booking.status === 'requested' || booking.status === 'confirmed');
  const past = bookings.filter((booking) => booking.status !== 'requested' && booking.status !== 'confirmed');

  function rows(items: Booking[]) {
    return <ul className="booking-list renter-booking-list">
      {items.map((booking) => (
        <li key={booking.id}>
          <div>
            <h3>{name(booking)}</h3>
            {booking.reason && <p className="booking-reason"><strong>Reason</strong> {booking.reason}</p>}
            <p>{formatDay(bookingDay(new Date(booking.starts_at)))} · {intervalLabel(booking)} ICT (UTC+7) · BK-{booking.id}</p>
          </div>
          <span className={`badge ${booking.status}`}>{booking.status}</span>
          <BookingProgress booking={booking} />
          {booking.can_change && <div className="row-actions">
            <button aria-label={`Edit booking BK-${booking.id}`} onClick={() => onEdit(booking)}>Edit booking</button>
            <button aria-label={`Cancel booking BK-${booking.id}`}
              onClick={() => { setError(''); setTarget(booking); }}>Cancel</button>
          </div>}
        </li>
      ))}
    </ul>;
  }

  return (
    <>
      <h1>My Bookings</h1>
      <p className="intro">Track requests and manage your bookings.</p>
      <section className="card history" aria-labelledby="history-title">
        <div className="booking-history-heading">
          <h2 id="history-title">Active bookings</h2>
          <button onClick={onRefresh} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
        </div>
        {refreshError && <p className="error" role="alert">{refreshError}</p>}
        {active.length ? rows(active) : !refreshError && <p role="status">{refreshing ? 'Loading bookings…' : 'No active bookings.'}</p>}
        {past.length > 0 && <section className="past-bookings" aria-labelledby="past-title">
          <h2 id="past-title">Past bookings</h2>
          {rows(past)}
        </section>}
      </section>
      <dialog ref={dialog} aria-labelledby="cancel-title" onCancel={(event) => {
        event.preventDefault();
        if (!pending) close();
      }}>
        {target && <>
          <h2 id="cancel-title">Cancel this booking?</h2>
          <p>{name(target)} · BK-{target.id}</p>
          <p>{formatDay(bookingDay(new Date(target.starts_at)))} · {intervalLabel(target)}</p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions">
            <button autoFocus disabled={pending} onClick={close}>Keep booking</button>
            <button className="primary" disabled={pending || !bookings.some((row) => row.id === target.id && row.can_change)}
              onClick={confirm}>{pending ? 'Cancelling…' : 'Confirm cancellation'}</button>
          </div>
        </>}
      </dialog>
    </>
  );
}
