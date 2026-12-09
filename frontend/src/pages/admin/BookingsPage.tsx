import { AdminDirectory, type DirectoryPageProps } from './AdminDirectory';

export function BookingsPage(props: DirectoryPageProps) {
  return <AdminDirectory {...props} mode="bookings" heading="Bookings"
    description="Search and manage reservations on behalf of users." />;
}
