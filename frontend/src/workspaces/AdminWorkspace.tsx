import { useEffect, useMemo, useState } from 'react';
import { Brand } from '../components/Brand';
import { ProfilePage } from '../pages/account/ProfilePage';
import { bookingApi, type AdminBooking, type AdminUser, type BookingInput, type Resource } from '../api';
import { EditBookingPage } from '../pages/renter/EditBookingPage';
import { bookableResources, bookingDay, bookingResourceName } from '../utils/bookingSchedule';
import { AddDeleteEquipmentPage } from '../pages/admin/AddDeleteEquipmentPage';
import { AvailabilityPage } from '../pages/admin/AvailabilityPage';
import { BookingRequestsPage } from '../pages/admin/BookingRequestsPage';
import { BookingsPage } from '../pages/admin/BookingsPage';
import { RegistrationRequestsPage } from '../pages/admin/RegistrationRequestsPage';
import { UsersPage } from '../pages/admin/UsersPage';

const directoryPages = { users: UsersPage, bookings: BookingsPage, requests: BookingRequestsPage };

const sections = [
  ['users', 'Users'], ['bookings', 'Bookings'], ['requests', 'Booking Requests'], ['equipment', 'Add & Delete Equipment'], ['availability', 'Availability'],
  ['registrations', 'Registration requests'], ['profile', 'Profile'],
] as const;
type Section = typeof sections[number][0];
type View = { page: Section; owner?: string; resource?: number; day?: string } |
  { page: 'edit'; booking: AdminBooking };

export function AdminWorkspace({ session, onExpire, onSignOut, onPasswordChanged }: {
  session: { token: string; username: string };
  onExpire: (token: string) => void;
  onSignOut: () => void;
  onPasswordChanged: () => void;
}) {
  const api = useMemo(() => bookingApi(session.token, () => onExpire(session.token)), [session.token, onExpire]);
  const editApi = useMemo(() => ({
    availability: api.admin.availability,
    save: (input: BookingInput, id?: number) => id === undefined
      ? Promise.reject(new Error('Select a booking before saving changes.')) : api.admin.save(input, id),
  }), [api]);
  const [resources, setResources] = useState<Resource[]>([]);
  const [view, setView] = useState<View>({ page: 'users' });
  const [notice, setNotice] = useState<{ text: string; booking?: AdminBooking }>();
  const [catalogError, setCatalogError] = useState('');
  const [catalogRevision, setCatalogRevision] = useState(0);

  useEffect(() => {
    let current = true;
    setCatalogError('');
    api.resources().then((items) => {
      if (current) setResources(items);
    }).catch((error: Error) => {
      if (current) setCatalogError(error.message);
    });
    return () => { current = false; };
  }, [api, catalogRevision]);

  function navigate(next: View) {
    setNotice(undefined);
    setView(next);
    if (next.page === 'availability') setCatalogRevision((value) => value + 1);
  }

  const activeSection = view.page === 'edit' ? 'bookings' : view.page;
  const catalog = bookableResources(resources);
  const editedResource = view.page === 'edit' && resources.find((item) => item.id === view.booking.resource_id);
  const editResources = editedResource && !catalog.some((item) => item.id === editedResource.id)
    ? [editedResource, ...catalog] : catalog;

  function equipmentAdded(resource: Resource) {
    setResources((current) => [...current.filter((item) => item.id !== resource.id), resource]);
    setCatalogRevision((value) => value + 1);
  }

  function equipmentDeleted(id: number) {
    setResources((current) => current.filter((item) => item.id !== id));
    setCatalogRevision((value) => value + 1);
  }

  function renderDirectory(page: keyof typeof directoryPages, owner?: string) {
    const DirectoryPage = directoryPages[page];
    return <DirectoryPage key={`${page}-${owner ?? ''}`} owner={owner}
      api={api.admin} resourceName={(booking) => bookingResourceName(booking, resources)}
      onUser={(user: AdminUser) => navigate({ page: 'bookings', owner: user.username })}
      onEdit={(booking) => navigate({ page: 'edit', booking })}
      onCancel={(booking) => setNotice({ text: `Booking BK-${booking.id} cancelled.`, booking })} />;
  }

  return (
    <div className="workspace">
      <aside className="sidebar admin-sidebar">
        <Brand />
        <span className="admin-label">Administration</span>
        <nav aria-label="Admin workspace">
          {sections.map(([page, label]) => <button key={page}
            aria-current={activeSection === page ? 'page' : undefined} onClick={() => navigate({ page })}>{label}</button>)}
        </nav>
      </aside>
      <header className="topbar">
        <span>Admin workspace</span>
        <div><span>{session.username}</span><button onClick={onSignOut}>Sign out</button></div>
      </header>
      <main className="workspace-content admin-content">
        {catalogError && view.page !== 'profile' && view.page !== 'registrations' && <p className="error" role="alert">{catalogError} <button
          onClick={() => setCatalogRevision((value) => value + 1)}>Retry loading resources</button></p>}
        {notice && <div className="notice admin-notice" role="status">
          <span>{notice.text}</span>
          {notice.booking && <button onClick={() => {
            const booking = notice.booking!;
            navigate({ page: 'availability', resource: booking.resource_id, day: bookingDay(new Date(booking.starts_at)) });
          }}>View availability</button>}
        </div>}
        {view.page === 'edit' ? (
          editResources.length ? <EditBookingPage key={view.booking.id} api={editApi} resources={editResources}
            booking={view.booking} owner={view.booking.owner}
            onBack={() => navigate({ page: 'bookings' })}
            onStale={() => {
              setView({ page: 'bookings' });
              setNotice({ text: 'That booking can no longer be changed.' });
            }}
            onSaved={(booking) => {
              setView({ page: 'bookings' });
              setNotice({ text: `Booking BK-${booking.id} updated for ${booking.owner}.`, booking });
            }} /> : <p role="status">Loading resources…</p>
        ) : view.page === 'equipment' ? (
          <AddDeleteEquipmentPage equipment={resources.filter((resource) => resource.kind === 'equipment')}
            submit={api.admin.addEquipment} onCreated={equipmentAdded}
            deleteEquipment={api.admin.deleteEquipment} onDeleted={equipmentDeleted}
            onBack={() => navigate({ page: 'bookings' })}
            onAvailability={(resource) => navigate({ page: 'availability', resource: resource.id })} />
        ) : view.page === 'availability' ? (
          <AvailabilityPage key={`${view.resource ?? ''}-${view.day ?? ''}`} resources={catalog}
            resource={view.resource} day={view.day} load={api.admin.availability} />
        ) : view.page === 'registrations' ? (
          <RegistrationRequestsPage api={api.admin} />
        ) : view.page === 'profile' ? (
          <ProfilePage username={session.username} changePassword={api.changePassword} onPasswordChanged={onPasswordChanged} />
        ) : (
          renderDirectory(view.page, view.owner)
        )}
      </main>
    </div>
  );

}
