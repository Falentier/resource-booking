import { AdminDirectory, type DirectoryPageProps } from './AdminDirectory';

export function BookingRequestsPage(props: DirectoryPageProps) {
  return <AdminDirectory {...props} mode="requests" heading="Booking Requests"
    description="Review and approve or reject booking requests." />;
}
