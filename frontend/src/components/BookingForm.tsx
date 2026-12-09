import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, type Availability, type Booking, type BookingInput, type Resource } from '../api';
import { approvalHint, BookingDetails } from './BookingDetails';
import { BookingSelect, ResourceSelect } from './BookingSelect';
import { atHour, bookingDay, clock, dateOptions, formatDay, hours, resourceName, slotState } from '../utils/bookingSchedule';

export interface BookingFormProps<T extends BookingInput> {
  api: {
    availability: (resource: number, day: string, signal: AbortSignal) => Promise<Availability>;
    save: (input: BookingInput, id?: number) => Promise<T>;
  };
  resources: Resource[];
  booking?: BookingInput & { id: number; status?: Booking['status'] | 'returned' };
  initialSlot?: BookingInput;
  owner?: string;
  onSaved: (booking: T) => void;
  onStale: () => void;
  onBack: () => void;
  heading: string;
  intro: string;
}

export function BookingForm<T extends BookingInput>({ api, resources, booking, initialSlot, owner, onSaved, onStale, onBack, heading, intro }: BookingFormProps<T>) {
  const dates = dateOptions();
  const initial = booking ?? initialSlot;
  const originalDay = initial && bookingDay(new Date(initial.starts_at));
  const [day, setDay] = useState(() =>
    dates.find((date) => !date.weekend && date.day === originalDay)?.day ??
    dates.find((date) => !date.weekend)?.day ?? '');
  const [resource, setResource] = useState(() => resources.find((r) => r.id === initial?.resource_id)?.id ?? resources[0]?.id ?? 0);
  const [selected, setSelected] = useState<number[]>(() =>
    initial && originalDay === day && resource === initial.resource_id
      ? hours.filter((hour) => Date.parse(atHour(day, hour)) >= Date.parse(initial.starts_at) &&
        Date.parse(atHour(day, hour + 1)) <= Date.parse(initial.ends_at))
      : []);
  const [availability, setAvailability] = useState<Availability>();
  const [availabilityError, setAvailabilityError] = useState('');
  const [error, setError] = useState('');
  const [reason, setReason] = useState(booking?.reason ?? '');
  const [reasonError, setReasonError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [review, setReview] = useState<BookingInput>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!resource || !day) return;
    const controller = new AbortController();
    setAvailability(undefined);
    setAvailabilityError('');
    api.availability(resource, day, controller.signal).then((result) => {
      if (!controller.signal.aborted) setAvailability(result);
    }).catch((err: Error) => {
      if (!controller.signal.aborted) setAvailabilityError(err.message);
    });
    return () => controller.abort();
  }, [api, resource, day, revision]);

  const schedule = availability?.resource_id === resource && availability.date === day ? availability : undefined;
  const activeResource = resources.find((item) => item.id === resource);
  const confirmedEdit = !owner && booking?.status === 'confirmed';
  const reasonRequired = !booking || Boolean(booking.reason);
  const underMaintenance = activeResource?.maintenance ||
    Boolean(schedule && 'maintenance' in schedule && schedule.maintenance);
  const slots = hours.map((hour) => ({ hour,
    state: schedule && !underMaintenance ? slotState(schedule, hour, booking) : 'unavailable',
  }));
  const valid = selected.length > 0 && selected.every((hour) => slots.find((slot) => slot.hour === hour)?.state === 'available');
  const validDay = dates.some((date) => date.day === day && !date.weekend);
  const alternative = conflict && schedule && selected.length > 0
    ? hours.map((start) => hours.filter((hour) => hour >= start && hour < start + selected.length))
      .find((candidate) => candidate.length === selected.length &&
        candidate.every((hour) => !selected.includes(hour) && slots.find((slot) => slot.hour === hour)?.state === 'available'))
    : undefined;

  function clearFeedback() {
    setError('');
    setConflict(false);
  }

  function toggle(hour: number) {
    clearFeedback();
    if (selected.includes(hour)) {
      const remaining = selected.filter((current) => current !== hour);
      if (remaining.length && remaining.at(-1)! - remaining[0] + 1 !== remaining.length) {
        setError('Remove hours from either end to keep your booking continuous.');
        return;
      }
      setSelected(remaining);
      return;
    }
    if (selected.length && hour !== selected[0] - 1 && hour !== selected.at(-1)! + 1) {
      setError('Select adjacent hours, or clear the selection to start a different booking.');
      return;
    }
    setSelected([...selected, hour].sort((a, b) => a - b));
  }

  useEffect(() => {
    if (review && !dialog.current?.open) dialog.current?.showModal();
  }, [review]);

  function closeReview() {
    dialog.current?.close();
    setReview(undefined);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || !validDay || saving.current || review) return;
    const trimmedReason = reason.trim();
    if (!owner && reasonRequired && !trimmedReason) {
      setReasonError('Enter a reason for this booking.');
      return;
    }
    const input = {
      resource_id: resource, starts_at: atHour(day, selected[0]), ends_at: atHour(day, selected.at(-1)! + 1),
      reason: !owner && trimmedReason ? trimmedReason : undefined,
    };
    const changed = booking && (booking.resource_id !== resource ||
      Date.parse(booking.starts_at) !== Date.parse(input.starts_at) ||
      Date.parse(booking.ends_at) !== Date.parse(input.ends_at));
    if (!booking || (confirmedEdit && changed)) {
      clearFeedback();
      setReview(input);
    } else {
      void save(input);
    }
  }

  async function save(input: BookingInput) {
    if (saving.current) return;
    if (!validDay || !schedule || underMaintenance ||
        selected.some((hour) => slotState(schedule, hour, booking) !== 'available')) {
      closeReview();
      setError('This time is no longer available. Choose another time.');
      setRevision((value) => value + 1);
      return;
    }
    saving.current = true;
    setPending(true);
    clearFeedback();
    try {
      const saved = await api.save(input, booking?.id);
      closeReview();
      onSaved(saved);
    } catch (err) {
      closeReview();
      setError((err as Error).message);
      if (err instanceof ApiError && err.code === 'slot_conflict') {
        setConflict(true);
        setAvailability(undefined);
        setRevision((value) => value + 1);
      }
      if (err instanceof ApiError && (err.code === 'booking_locked' || err.status === 404) && booking) onStale();
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <h1>{heading}</h1>
      <p className="intro">{confirmedEdit ? 'Choose a new resource or time and review your change.' : intro}</p>
      <div className={activeResource ? 'form-layout with-details' : 'form-layout'}>
        <form className="card booking-form" onSubmit={submit}>
          <fieldset disabled={pending}>
            {owner && <div className="booking-owner"><span>Booking owner</span><strong>{owner}</strong></div>}
            <ResourceSelect value={resource} resources={resources}
              onChange={(value) => { setResource(value); setSelected([]); clearFeedback(); }} />
            <BookingSelect label="Date" value={validDay ? day : ''}
              options={dates.map((date) => ({ value: date.day, disabled: date.weekend,
                label: `${formatDay(date.day)}${date.weekend ? ' · Weekend' : ''}` }))}
              onChange={(value) => { setDay(value); setSelected([]); clearFeedback(); }} />
            <div className="slot-section">
              <h2>Select booking hours · ICT (UTC+7)</h2>
              <p>Select adjacent one-hour slots. Gray slots are booked.</p>
              {!schedule && validDay && !availabilityError && <p role="status">Checking availability…</p>}
              {availabilityError && <p className="error" role="alert">{availabilityError} <button type="button"
                onClick={() => setRevision((value) => value + 1)}>Try again</button></p>}
              {schedule && !slots.some((slot) => slot.state === 'available') && <p role="status">
                {underMaintenance ? 'This resource is under maintenance.' : 'No hours are available on this date.'}
              </p>}
              <div className="slots">
                {slots.map(({ hour, state }) => {
                  const label = `${clock(hour)}–${clock(hour + 1)}`;
                  const pressed = selected.includes(hour) && state === 'available';
                  return <button key={hour} type="button" className={`slot ${state}`} disabled={state !== 'available'}
                    aria-label={state === 'booked' ? `${label}, booked` : label}
                    aria-pressed={pressed} onClick={() => toggle(hour)}>
                    {label}{state === 'booked' && <small>Booked</small>}{pressed && <span aria-hidden="true"> ✓</span>}
                  </button>;
                })}
              </div>
            </div>
            {selected.length > 0 && <div className="selection" aria-live="polite">
              <span>{clock(selected[0])}–{clock(selected.at(-1)! + 1)} · {selected.length} {selected.length === 1 ? 'hour' : 'hours'}</span>
              <button type="button" onClick={() => { setSelected([]); clearFeedback(); }}>Clear selection</button>
            </div>}
            {!owner && <div className="booking-reason-field">
              <label htmlFor="booking-reason">Booking reason {reasonRequired ? '(required)' : '(optional)'}</label>
              <p id="booking-reason-hint">Tell the admin why you need this resource. Up to 500 characters.</p>
              <textarea id="booking-reason" rows={3} value={reason} maxLength={500} required={reasonRequired}
                placeholder="Example: Weekly team meeting" aria-invalid={Boolean(reasonError)}
                aria-describedby={reasonError ? 'booking-reason-hint booking-reason-error' : 'booking-reason-hint'}
                onChange={(event) => { setReason(event.target.value); setReasonError(''); }} />
              {reasonError && <p id="booking-reason-error" className="error" role="alert">{reasonError}</p>}
            </div>}
            {error && <p className="error" role="alert">{error}</p>}
            {alternative && <button type="button" onClick={() => { setSelected(alternative); clearFeedback(); }}>
              Choose available time {clock(alternative[0])}–{clock(alternative.at(-1)! + 1)}
            </button>}
            {!booking && <p>{approvalHint}</p>}
            {confirmedEdit && <div className="booking-feedback warning">
              <strong>Approval required for changes</strong>
              <p>Sending a slot change releases your current slot and returns the booking to Requested.</p>
            </div>}
            <div className="actions">
              <button className="primary" disabled={!valid || !validDay || pending}>
                {pending ? 'Saving…' : confirmedEdit ? 'Review change' : booking ? 'Save changes' : 'Review request'}
              </button>
              {booking && <button type="button" onClick={onBack}>{owner ? 'Back to bookings' : 'Back to My Bookings'}</button>}
            </div>
          </fieldset>
        </form>
        {activeResource && <aside className="card details">
          <h2>{resourceName(activeResource, resources)}</h2>
          <span className="badge">{activeResource.kind === 'room' ? 'Meeting room' : 'Equipment'}</span>
          <hr />
          <p>Opening hours</p>
          <strong>{activeResource.opening_time.slice(0, 5)}–{activeResource.closing_time.slice(0, 5)}</strong>
        </aside>}
      </div>
      <dialog className="booking-dialog" ref={dialog} aria-labelledby="review-title" onCancel={(event) => {
        event.preventDefault();
        if (!saving.current) closeReview();
      }}>
        {review && activeResource && <>
          <h2 id="review-title">{booking ? 'Review booking change' : 'Review booking request'}</h2>
          <p>{booking ? 'Your original slot will be released. The new slot needs admin approval.' : approvalHint}</p>
          <BookingDetails resource={resourceName(activeResource, resources)} slot={review} />
          <div className="actions">
            <button autoFocus disabled={pending} onClick={closeReview}>Back</button>
            <button className="primary" disabled={pending} onClick={() => void save(review)}>
              {pending ? 'Sending…' : 'Send request'}
            </button>
          </div>
        </>}
      </dialog>
    </>
  );
}
