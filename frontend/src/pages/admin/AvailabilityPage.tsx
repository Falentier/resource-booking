import { useEffect, useState } from 'react';
import type { AdminAvailability as Schedule, Resource } from '../../api';
import { BookingSelect, ResourceSelect } from '../../components/BookingSelect';
import { atHour, clock, dateOptions, formatDay, hours } from '../../utils/bookingSchedule';

export function AvailabilityPage({ resources, resource: initialResource, day: initialDay, load }: {
  resources: Resource[];
  resource?: number;
  day?: string;
  load: (resource: number, day: string, signal: AbortSignal) => Promise<Schedule>;
}) {
  const dates = dateOptions();
  const [resource, setResource] = useState(initialResource ?? 0);
  const [day, setDay] = useState(() => initialDay ?? dates.find((date) => !date.weekend)?.day ?? '');
  const [schedule, setSchedule] = useState<Schedule>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const selectedResource = resources.some((item) => item.id === resource) ? resource : resources[0]?.id;

  useEffect(() => {
    if (!selectedResource || !day) return;
    const controller = new AbortController();
    setError('');
    setSchedule(undefined);
    load(selectedResource, day, controller.signal).then((result) => {
      if (!controller.signal.aborted) setSchedule(result);
    }).catch((err: Error) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [day, load, revision, selectedResource]);

  const current = schedule?.date === day && schedule.resource_id === selectedResource ? schedule : undefined;
  const maintenance = current?.maintenance || resources.find((item) => item.id === selectedResource)?.maintenance;
  const options = dates.map((date) => ({ value: date.day, disabled: date.weekend,
    label: `${formatDay(date.day)}${date.weekend ? ' · Weekend' : ''}` }));
  if (day && !options.some((option) => option.value === day)) options.unshift({ value: day, disabled: false, label: formatDay(day) });

  return <>
    <h1>Availability</h1>
    <p className="intro">Check a resource and date before changing a reservation.</p>
    <section className="card admin-card admin-narrow" aria-label="Resource schedule">
      {selectedResource ? <>
        <ResourceSelect value={selectedResource} resources={resources} onChange={setResource} />
        <BookingSelect label="Date" value={day} options={options} onChange={setDay} />
      </> : <p role="status">Loading resources…</p>}
      {error && <p className="error" role="alert">{error} <button onClick={() => setRevision((value) => value + 1)}>Try again</button></p>}
      {!error && !current && selectedResource && <p role="status">Checking availability…</p>}
      {current && <>
        {maintenance && <p className="error" role="status">Maintenance hold · Unavailable for booking</p>}
        <ul className="slots admin-slots" aria-label="Hourly availability">
          {hours.map((hour) => {
            const start = Date.parse(atHour(day, hour));
            const end = Date.parse(atHour(day, hour + 1));
            const busy = current.busy.some((item) => start < Date.parse(item.ends_at) && end > Date.parse(item.starts_at));
            const available = current.available.some((item) => start >= Date.parse(item.starts_at) && end <= Date.parse(item.ends_at));
            const status = maintenance ? 'Maintenance hold' : busy ? 'Booked' : available ? 'Available' : 'Unavailable';
            return <li className={`slot ${status.toLowerCase().replaceAll(' ', '-')}`} key={hour}>
              {clock(hour)}–{clock(hour + 1)} <small>{status}</small>
            </li>;
          })}
        </ul>
      </>}
    </section>
  </>;
}
