import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, type BookingApi, type RegistrationRequest } from '../../api';

type Decision = 'approve' | 'reject';
const dateTime = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok',
});

export function RegistrationRequestsPage({ api }: {
  api: Pick<BookingApi['admin'], 'registrationRequests' | 'approveRegistration' | 'rejectRegistration'>;
}) {
  const [rows, setRows] = useState<RegistrationRequest[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState<{ row: RegistrationRequest; decision: Decision }>();
  const [username, setUsername] = useState('');
  const [saving, setSaving] = useState(false);
  const [decisionError, setDecisionError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    api.registrationRequests(signal)
      .then((requests) => { if (!signal.aborted) setRows(requests); })
      .catch((err: Error) => { if (!signal.aborted) setError(err.message); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, revision]);

  useEffect(() => {
    if (target && !dialog.current?.open) dialog.current?.showModal();
  }, [target]);

  function close() {
    dialog.current?.close();
    setTarget(undefined);
  }

  function review(row: RegistrationRequest, decision: Decision) {
    setNotice('');
    setDecisionError('');
    setUsername('');
    setTarget({ row, decision });
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || saving || !canDecide) return;
    setSaving(true);
    setDecisionError('');
    try {
      const updated = target.decision === 'approve'
        ? await api.approveRegistration(target.row.id, username)
        : await api.rejectRegistration(target.row.id);
      setRows((current) => current.map((row) => row.id === updated.id ? updated : row));
      setNotice(updated.status === 'approved' && updated.username
        ? `Registration for ${updated.email} was approved with username ${updated.username}.`
        : `Registration for ${updated.email} was ${updated.status}.`);
      close();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'duplicate_username') {
        setDecisionError('That username is already in use. Choose a different username.');
      } else {
        setDecisionError((err as Error).message);
        if (err instanceof ApiError && (err.status === 404 || err.status === 409)) {
          setRevision((value) => value + 1);
        }
      }
    } finally {
      setSaving(false);
    }
  }

  const canDecide = !loading && !error && rows.some((row) => row.id === target?.row.id && row.status === 'pending');
  return (
    <section className="registration-requests" aria-labelledby="registration-requests-heading">
      <h1 id="registration-requests-heading">Registration requests</h1>
      <p className="intro">Review new renter accounts.</p>
      {notice && <p className="notice" role="status">{notice}</p>}
      {loading ? <p role="status">Loading registration requests…</p> : error ? (
        <p className="error" role="alert">{error}{' '}
          <button onClick={() => setRevision((value) => value + 1)}>Try again</button>
        </p>
      ) : rows.length === 0 ? <p>No registration requests.</p> : (
        <ul className="registration-list">
          {rows.map((row) => (
            <li className="card" key={row.id}>
              <div className="registration-summary">
                <h2>{row.email}</h2>
                <span className={`badge ${row.status}`}>{row.status}</span>
              </div>
              {row.status === 'approved' && row.username && <p>Username {row.username}</p>}
              <p>Phone {row.phone}</p>
              {row.employee_id && <p>Employee ID {row.employee_id}</p>}
              <p>Thai national ID <span aria-label={`Ending in ${row.national_id_last4}`}>•••••••••{row.national_id_last4}</span></p>
              <p>Submitted <time dateTime={row.created_at}>{dateTime.format(new Date(row.created_at))}</time></p>
              {row.status === 'pending' && <div className="row-actions registration-actions">
                <button aria-label={`Reject registration for ${row.email}`} onClick={() => review(row, 'reject')}>Reject</button>
                <button className="primary" aria-label={`Approve registration for ${row.email}`}
                  onClick={() => review(row, 'approve')}>Approve</button>
              </div>}
            </li>
          ))}
        </ul>
      )}
      <dialog ref={dialog} aria-labelledby="registration-decision-title" onCancel={(event) => {
        event.preventDefault();
        if (!saving) close();
      }}>
        {target && <form onSubmit={confirm}>
          <h2 id="registration-decision-title">{target.decision === 'approve' ? 'Approve registration?' : 'Reject registration?'}</h2>
          <p>{target.row.email}</p>
          <p>{target.decision === 'approve' ? 'The renter will be able to sign in.' : 'The renter will be unable to sign in.'}</p>
          {target.decision === 'approve' && <div className="registration-field approval-username">
            <label>Username
              <input autoFocus required name="username" autoComplete="off" spellCheck={false}
                pattern={String.raw`[A-Za-z0-9][A-Za-z0-9._\-]{2,31}`} value={username} readOnly={saving}
                aria-describedby="approval-username-format" onChange={(event) => setUsername(event.target.value)} />
            </label>
            <small id="approval-username-format">Use 3–32 ASCII letters, digits, dots, underscores, or hyphens.
              Start with a letter or digit.</small>
          </div>}
          {decisionError && <p className="error" role="alert">{decisionError}</p>}
          <div className="actions">
            <button type="button" autoFocus={target.decision === 'reject'} disabled={saving} onClick={close}>Cancel</button>
            <button className="primary" disabled={saving || !canDecide}>
              {saving ? 'Saving…' : target.decision === 'approve' ? 'Confirm approval' : 'Confirm rejection'}
            </button>
          </div>
        </form>}
      </dialog>
    </section>
  );
}
