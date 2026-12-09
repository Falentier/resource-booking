import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, type AdminBooking, type AdminUser, type BookingApi } from '../../api';
import { BookingDetails } from '../../components/BookingDetails';
import { bookingDay, formatDay, intervalLabel } from '../../utils/bookingSchedule';
import { UserDetailsDialog } from './UserDetailsDialog';

type DirectoryView = 'users' | 'bookings' | 'requests';
type BookingAction = 'approve' | 'reject' | 'cancel';
export interface DirectoryPageProps {
  owner?: string;
  api: BookingApi['admin'];
  resourceName: (booking: AdminBooking) => string;
  onUser: (row: AdminUser) => void;
  onEdit: (row: AdminBooking) => void;
  onCancel: (row: AdminBooking) => void;
}

const when = (row: AdminBooking) =>
  `${formatDay(bookingDay(new Date(row.starts_at)))} · ${intervalLabel(row)}`;

const actionCopy = {
  approve: { title: 'Approve booking request?', confirm: 'Confirm approval', pending: 'Approving…' },
  reject: { title: 'Reject booking request?', confirm: 'Confirm rejection', pending: 'Rejecting…' },
  cancel: { title: 'Cancel this booking?', confirm: 'Confirm cancellation', pending: 'Cancelling…' },
};

function canTakeAction(row: AdminBooking, action: BookingAction) {
  switch (action) {
    case 'approve': return row.can_approve;
    case 'reject': return row.can_reject;
    case 'cancel': return row.can_change;
  }
}

export function AdminDirectory({ mode, owner, api, resourceName, onUser, onEdit, onCancel, heading, description }: DirectoryPageProps & {
  mode: DirectoryView;
  heading: string;
  description: string;
}) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [detailsUsername, setDetailsUsername] = useState<string>();
  const [deletedUsername, setDeletedUsername] = useState<string>();
  const [bookings, setBookings] = useState<AdminBooking[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [target, setTarget] = useState<{ row: AdminBooking; action: BookingAction }>();
  const [mutating, setMutating] = useState(false);
  const mutation = useRef(false);
  const [actionError, setActionError] = useState('');
  const [decision, setDecision] = useState<{ row: AdminBooking; result: 'approved' | 'rejected' | 'conflict' }>();
  const [unavailable, setUnavailable] = useState<number[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const requests = mode === 'requests';

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    const result = mode === 'users'
      ? api.users(query, signal).then((rows) => { if (!signal.aborted) setUsers(rows); })
      : api.bookings(query, owner ?? '', signal, requests ? 'requested' : undefined)
        .then((rows) => { if (!signal.aborted) setBookings(rows); });
    result.catch((err: Error) => { if (!signal.aborted) setError(err.message); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, mode, owner, query, requests, revision]);

  useEffect(() => {
    if (target && !dialog.current?.open) dialog.current?.showModal();
  }, [target]);

  function search(event: FormEvent) {
    event.preventDefault();
    setQuery(input.trim());
    setRevision((value) => value + 1);
  }

  function userDeleted(username: string) {
    setDetailsUsername(undefined);
    setDeletedUsername(username);
    setUsers((rows) => rows.filter((row) => row.username !== username));
    setRevision((value) => value + 1);
    pageHeading.current?.focus();
  }

  function close() {
    dialog.current?.close();
    setTarget(undefined);
  }

  function open(row: AdminBooking, action: BookingAction) {
    setActionError('');
    setTarget({ row, action });
  }

  async function confirm() {
    if (!target || mutation.current) return;
    const { action, row } = target;
    mutation.current = true;
    setMutating(true);
    setActionError('');
    try {
      const saved = await api[action](row.id);
      setBookings((rows) => rows.map((row) => row.id === saved.id ? saved : row));
      close();
      if (action === 'approve') setDecision({ row: saved, result: 'approved' });
      else if (action === 'reject') setDecision({ row: saved, result: 'rejected' });
      else onCancel(saved);
    } catch (err) {
      if (action === 'approve' && err instanceof ApiError && err.code === 'slot_conflict') {
        setDecision({ row, result: 'conflict' });
        setUnavailable((ids) => [...ids, row.id]);
        close();
      } else {
        setActionError((err as Error).message);
        if (err instanceof ApiError && (err.status === 404 || err.status === 409)) {
          setRevision((value) => value + 1);
        }
      }
    } finally {
      mutation.current = false;
      setMutating(false);
    }
  }

  const directory = mode === 'users';
  const count = directory ? users.length : bookings.length;
  const conflict = decision?.result === 'conflict';
  const pending = bookings.filter((row) => row.status === 'requested').length;
  const firstApprovable = bookings.find((row) => row.can_approve && !unavailable.includes(row.id))?.id;
  return <>
    <h1 ref={pageHeading} tabIndex={-1}>{owner ? `Bookings for ${owner}` : heading}</h1>
    <p className="intro">{description}</p>
    {directory && deletedUsername && <p className="notice" role="status">Renter account {deletedUsername} deleted.</p>}
    <section className="card admin-card" aria-label={heading}>
      {requests ? <>
        <div className="booking-history-heading">
          <h2>Requests</h2>
          <span className="badge requested pending-count" role="status">{pending} awaiting approval</span>
        </div>
        {decision ? <div className={`booking-feedback ${conflict ? 'warning' : 'success'}`}
          role={conflict ? 'alert' : 'status'}>
          <strong>{conflict ? 'Time slot already reserved' : decision.result === 'rejected' ? 'Booking request rejected' : 'Booking approved'}</strong>
          <p>{conflict
            ? `An overlapping booking already reserves this slot. BK-${decision.row.id} remains Requested.`
            : decision.result === 'rejected' ? `BK-${decision.row.id} is Rejected.`
            : `BK-${decision.row.id} is Confirmed. ${resourceName(decision.row)} is reserved for ${intervalLabel(decision.row)} `}</p>
          {conflict && <button className="refresh-requests" disabled={loading} onClick={() => {
            setDecision(undefined);
            setUnavailable([]);
            setRevision((value) => value + 1);
          }}>Refresh requests</button>}
        </div> : <p>Requested bookings leave the slot available until approval.</p>}
      </> : <form className="admin-search" onSubmit={search}>
        <label>{directory ? 'Search users' : 'Search bookings'}
          <input type="search" value={input} onChange={(event) => setInput(event.target.value)}
            placeholder={directory ? 'Username' : 'Booking ID, owner, or resource'} maxLength={100} />
        </label>
        <button className="primary">Search</button>
        {query && <button type="button" onClick={() => { setInput(''); setQuery(''); }}>Clear search</button>}
      </form>}
      {loading ? <p role="status">Loading {directory ? 'users' : 'bookings'}…</p> :
        error ? <p className="error" role="alert">{error} <button onClick={() => setRevision((value) => value + 1)}>Try again</button></p> :
        <>
          {!requests && <p className="result-count" role="status">{count} {count === 1 ? 'result' : 'results'}</p>}
          {count === 0 && <p>{requests ? 'No booking requests awaiting approval.' : query ? 'No matches for this search.' : 'No records to display.'}</p>}
          {requests && count > 0 && <div className="request-columns" aria-hidden="true"><span>Request</span><span>Status</span><span>Action</span></div>}
          <ul className={`booking-list admin-list${requests ? ' request-list' : ''}`}>
            {directory ? users.map((user) => <li key={user.username}>
              <div><h3>{user.username}</h3><p className="account-role">{user.role}</p></div>
              <div className="row-actions">
                <button aria-label={`View details for ${user.username}`} onClick={() => setDetailsUsername(user.username)}>View details</button>
                <button onClick={() => onUser(user)}>View bookings</button>
              </div>
            </li>) : bookings.map((row) => <li key={row.id}>
              <div>
                <h3>{resourceName(row)} · BK-{row.id}</h3>
                <p>{row.owner} · {when(row)}{requests ? ' (UTC+7)' : ''}</p>
                {row.reason && <p className="booking-reason"><strong>Reason</strong> {row.reason}</p>}
              </div>
              <span className={`badge ${row.status}`}>
                {row.status.replaceAll('_', ' ')}
              </span>
              <div className="row-actions">
                {requests ? <>
                  {row.status === 'confirmed' && <span className="approved-label">Approved</span>}
                  {row.status === 'requested' && (
                    unavailable.includes(row.id) || !row.can_approve ? <span className="unavailable-label">Slot unavailable</span> :
                    <button className={row.id === firstApprovable ? 'primary' : undefined}
                      aria-label={`Approve booking BK-${row.id}`} onClick={() => open(row, 'approve')}>Approve</button>
                  )}
                  {row.can_reject && <button aria-label={`Reject booking BK-${row.id}`}
                    onClick={() => open(row, 'reject')}>Reject</button>}
                </> : row.can_change && <>
                  <button aria-label={`Edit booking BK-${row.id}`} onClick={() => onEdit(row)}>Edit</button>
                  <button aria-label={`Cancel booking BK-${row.id}`} onClick={() => open(row, 'cancel')}>Cancel</button>
                </>}
              </div>
            </li>)}
          </ul>
        </>}
    </section>
    {detailsUsername && <UserDetailsDialog username={detailsUsername} load={api.userDetails} deleteUser={api.deleteUser}
      onClose={() => setDetailsUsername(undefined)} onDeleted={userDeleted} />}
    <dialog className={target && target.action !== 'cancel' ? 'booking-dialog' : undefined} ref={dialog} aria-labelledby="admin-action-title" onCancel={(event) => {
      event.preventDefault();
      if (!mutating) close();
    }}>
      {target && <>
        <h2 id="admin-action-title">{actionCopy[target.action].title}</h2>
        {target.action !== 'cancel' ? <>
          <p>{target.action === 'approve'
            ? `Approving BK-${target.row.id} for ${target.row.owner} reserves this slot and confirms the booking.`
            : `BK-${target.row.id} will appear as Rejected in ${target.row.owner}’s booking history.`}</p>
          <BookingDetails resource={resourceName(target.row)} slot={target.row} />
        </> : <>
          <p>{target.row.owner} · {resourceName(target.row)} · BK-{target.row.id}</p>
          <p>{when(target.row)}</p>
          <p>Cancelling releases this slot for other users.</p>
        </>}
        {actionError && <p className="error" role="alert">{actionError}</p>}
        <div className="actions">
          <button autoFocus onClick={close} disabled={mutating}>{target.action === 'cancel' ? 'Keep booking' : 'Back'}</button>
          <button className="primary" onClick={confirm}
            disabled={mutating || !bookings.some((row) => row.id === target.row.id && canTakeAction(row, target.action))}>
            {mutating ? actionCopy[target.action].pending : actionCopy[target.action].confirm}
          </button>
        </div>
      </>}
    </dialog>
  </>;
}
