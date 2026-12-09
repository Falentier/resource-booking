import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { AdminUserDetails, BookingApi } from '../../api';

export function UserDetailsDialog({ username, load, deleteUser, onClose, onDeleted }: {
  username: string;
  load: BookingApi['admin']['userDetails'];
  deleteUser: BookingApi['admin']['deleteUser'];
  onClose: () => void;
  onDeleted: (username: string) => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const deletionInFlight = useRef(false);
  const [details, setDetails] = useState<AdminUserDetails>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    load(username, controller.signal).then((profile) => {
      if (!controller.signal.aborted) setDetails(profile);
    }).catch((err: Error) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [attempt, load, username]);

  function close() {
    if (deletionInFlight.current) return;
    dialog.current?.close();
    onClose();
  }

  function askToDelete() {
    setConfirmation('');
    setDeleteError('');
    setConfirmingDelete(true);
  }

  async function confirmDelete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (deletionInFlight.current || details?.role !== 'renter' || confirmation !== details.username) return;
    deletionInFlight.current = true;
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteUser(details.username);
      dialog.current?.close();
      onDeleted(details.username);
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      deletionInFlight.current = false;
      setDeleting(false);
    }
  }

  return (
    <dialog ref={dialog} className="booking-dialog" aria-labelledby={title} onCancel={(event) => {
      event.preventDefault();
      close();
    }}>
      {confirmingDelete && details ? <>
        <h2 id={title}>Delete renter account?</h2>
        <p>Deleting <strong>{details.username}</strong> immediately ends their sessions and prevents sign-in.</p>
        <p>Future booking requests and confirmed bookings will be cancelled, freeing any reserved slots.</p>
        <p>Ongoing and past bookings stay in the record. Ongoing confirmed bookings keep their slots until they end.</p>
        <form onSubmit={confirmDelete}>
          <label>Type {details.username} to confirm
            <input autoFocus autoComplete="off" spellCheck={false} disabled={deleting} value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)} />
          </label>
          {deleteError && <p className="error" role="alert">{deleteError}</p>}
          <div className="actions">
            <button type="button" disabled={deleting} onClick={() => setConfirmingDelete(false)}>Back</button>
            <button type="submit" className="primary" disabled={deleting || confirmation !== details.username}>
              {deleting ? 'Deleting…' : 'Delete renter account'}
            </button>
          </div>
        </form>
      </> : <>
        <h2 id={title}>User details for {username}</h2>
        {details ? <dl className="booking-details">
          <div><dt>Username</dt><dd>{details.username}</dd></div>
          <div><dt>Role</dt><dd>{details.role === 'admin' ? 'Admin' : 'Renter'}</dd></div>
          <div><dt>Email</dt><dd>{details.email ?? 'Not recorded'}</dd></div>
          <div><dt>Employee ID</dt><dd>{details.employee_id ?? 'Not recorded'}</dd></div>
          <div><dt>Phone</dt><dd>{details.phone ?? 'Not recorded'}</dd></div>
          <div><dt>Thai national ID</dt><dd>{details.national_id_last4
            ? `Ending in ${details.national_id_last4}` : 'Not recorded'}</dd></div>
        </dl> : error ? <p className="error" role="alert">{error}</p> :
          <p role="status">Loading user details…</p>}
        <div className="actions">
          <button type="button" autoFocus onClick={close}>Close</button>
          {details?.role === 'renter' && <button type="button" onClick={askToDelete}>Delete renter account</button>}
          {error && <button type="button" onClick={() => setAttempt((count) => count + 1)}>Try again</button>}
        </div>
      </>}
    </dialog>
  );
}
