import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, bookingApi, type Booking, type BookingInput, type Resource } from '../api';
import { Brand } from '../components/Brand';
import { ProfilePage } from '../pages/account/ProfilePage';
import { BookAResourcePage } from '../pages/renter/BookAResourcePage';
import { BookingChatPage } from '../pages/renter/BookingChatPage';
import { EditBookingPage } from '../pages/renter/EditBookingPage';
import { McpConnectionPage } from '../pages/renter/McpConnectionPage';
import { MyBookingsPage } from '../pages/renter/MyBookingsPage';
import { RequestSentPage } from '../pages/renter/RequestSentPage';
import { bookableResources, bookingDay, dateOptions } from '../utils/bookingSchedule';
import type { Session } from './session';

type View = { page: 'form' | 'list' | 'chat' | 'mcp' | 'profile'; booking?: Booking; initialSlot?: BookingInput }
  | { page: 'sent'; booking: Booking };

export function RenterWorkspace({ session, onExpire, onSignOut, onPasswordChanged }: {
  session: Session;
  onExpire: (token: string) => void;
  onSignOut: () => void;
  onPasswordChanged: () => void;
}) {
  const api = useMemo(() => bookingApi(session.token, () => onExpire(session.token)), [session.token, onExpire]);
  const [resources, setResources] = useState<Resource[]>();
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [view, setView] = useState<View>({ page: 'form' });
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ text: string; cancelled?: Booking }>();
  const [bookingError, setBookingError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [bookingRevision, setBookingRevision] = useState(0);
  const viewingBookings = view.page === 'list';
  const refreshBookings = useCallback(() => setBookingRevision((value) => value + 1), []);

  useEffect(() => {
    let current = true;
    setError('');
    api.resources().then((catalog) => {
      if (current) setResources(catalog);
    }).catch((err: Error) => {
      if (current) setError(err.message);
    });
    return () => { current = false; };
  }, [api, revision]);

  useEffect(() => {
    if (!viewingBookings) return;
    const controller = new AbortController();
    setRefreshing(true);
    api.bookings(controller.signal).then((rows) => {
      if (!controller.signal.aborted) {
        setBookings(rows);
        setBookingError('');
      }
    }).catch((err: Error) => {
      if (!controller.signal.aborted) setBookingError(err.message);
    }).finally(() => {
      if (!controller.signal.aborted) setRefreshing(false);
    });
    return () => controller.abort();
  }, [api, viewingBookings, bookingRevision]);

  useEffect(() => {
    if (!viewingBookings) return;
    window.addEventListener('focus', refreshBookings);
    return () => window.removeEventListener('focus', refreshBookings);
  }, [viewingBookings, refreshBookings]);

  function remember(row: Booking) {
    setBookings((rows) => [row, ...rows.filter(({ id }) => id !== row.id)]);
  }

  function go(page: Exclude<View['page'], 'sent'>, initialSlot?: BookingInput) {
    setView({ page, initialSlot });
    setNotice(undefined);
    if (page === 'form' || page === 'list') setRevision((value) => value + 1);
    if (page === 'list' && viewingBookings) refreshBookings();
  }

  function onSaved(row: Booking) {
    remember(row);
    if (!view.booking) {
      setNotice(undefined);
      setView({ page: 'sent', booking: row });
      return;
    }
    const rerequested = view.booking.status === 'confirmed' && row.status === 'requested';
    setNotice({ text: rerequested ? 'Your previous slot was released. Your changes are awaiting admin approval.' :
      row.status === 'requested' ? 'Booking changes sent for admin approval.' : 'Booking updated.' });
    setView({ page: 'list' });
  }

  async function cancel(row: Booking) {
    try {
      const cancelled = await api.cancel(row.id);
      remember(cancelled);
      refreshBookings();
      setNotice({ text: 'Booking cancelled.', cancelled });
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'booking_locked' || err.status === 404)) {
        setRevision((value) => value + 1);
        refreshBookings();
      }
      throw err;
    }
  }

  const catalog = resources ? bookableResources(resources) : [];
  const formSlot = view.page === 'form' ? view.booking ?? view.initialSlot : undefined;
  const editResource = resources?.find((resource) => resource.id === formSlot?.resource_id);
  const formResources = editResource && !catalog.some((resource) => resource.id === editResource.id)
    ? [editResource, ...catalog] : catalog;
  const history = [...bookings].sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at) || b.id - a.id);
  const cancelled = notice?.cancelled;
  const canCheckReleasedSlot = cancelled && catalog.some(({ id }) => id === cancelled.resource_id) &&
    dateOptions().some(({ day, weekend }) => !weekend && day === bookingDay(new Date(cancelled.starts_at)));

  const FormPage = view.page === 'form' && view.booking ? EditBookingPage : BookAResourcePage;

  return (
    <div className={view.page === 'chat' ? 'workspace workspace--chat' : 'workspace'}>
      <aside className="sidebar">
        <Brand />
        <nav aria-label="Booking workspace">
          <button aria-current={view.page === 'sent' || (view.page === 'form' && !view.booking) ? 'page' : undefined} onClick={() => go('form')}>
            Book a resource
          </button>
          <button aria-current={view.page === 'list' || (view.page === 'form' && view.booking) ? 'page' : undefined} onClick={() => go('list')}>
            My Bookings
          </button>
          <button aria-current={view.page === 'chat' ? 'page' : undefined} onClick={() => go('chat')}>
            Booking chat
          </button>
          <button aria-current={view.page === 'mcp' ? 'page' : undefined} onClick={() => go('mcp')}>
            MCP Connection
          </button>
          <button aria-current={view.page === 'profile' ? 'page' : undefined} onClick={() => go('profile')}>
            Profile
          </button>
        </nav>
      </aside>
      <header className="topbar">
        <span>Booking workspace</span>
        <div><span>{session.email ?? session.username}</span><button onClick={onSignOut}>Sign out</button></div>
      </header>
      <main className="workspace-content">
        {notice && <div className="notice admin-notice">
          <span role="status">{notice.text}</span>
          {cancelled && canCheckReleasedSlot && <button onClick={() => go('form', cancelled)}>Check availability</button>}
        </div>}
        {view.page === 'profile' && <ProfilePage username={session.username}
          changePassword={api.changePassword} onPasswordChanged={onPasswordChanged} />}
        {view.page === 'mcp' && <McpConnectionPage loadStatus={api.mcpStatus} />}
        {error && view.page !== 'profile' && view.page !== 'mcp' && <p className="error" role="alert">{error} <button onClick={() => setRevision((value) => value + 1)}>Try again</button></p>}
        {!resources && !error && (view.page === 'form' || view.page === 'list') && <p role="status">Loading the booking workspace…</p>}
        {view.page === 'chat' && <BookingChatPage api={api} onSaved={remember} onUseForm={() => go('form')} onViewBookings={() => go('list')}
          onChooseSlot={(initialSlot) => go('form', initialSlot)} />}
        {resources && view.page === 'form' && (formResources.length ?
          <FormPage key={view.booking?.id ?? 'create'} api={api} resources={formResources} booking={view.booking} initialSlot={view.initialSlot}
            onSaved={onSaved} onBack={() => go('list')}
            onStale={() => {
              setRevision((value) => value + 1);
              setView({ page: 'list' });
              setNotice({ text: 'That booking can no longer be changed. Refreshing your bookings.' });
            }} /> : <p>No bookable resources are available.</p>)}
        {view.page === 'sent' && <RequestSentPage booking={view.booking} resources={resources ?? []}
          onViewBookings={() => go('list')} onBookAnother={() => go('form')} />}
        {resources && view.page === 'list' &&
          <MyBookingsPage resources={resources} bookings={history} onCancel={cancel} onRefresh={refreshBookings}
            refreshing={refreshing} refreshError={bookingError}
            onEdit={(booking) => { setNotice(undefined); setView({ page: 'form', booking }); }} />}
      </main>
    </div>
  );
}
