import { AdminDirectory, type DirectoryPageProps } from './AdminDirectory';

export function UsersPage(props: DirectoryPageProps) {
  return <AdminDirectory {...props} mode="users" heading="Users"
    description="Search for an account and open its booking history." />;
}
