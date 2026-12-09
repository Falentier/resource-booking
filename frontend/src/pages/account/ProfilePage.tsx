import { useState, type FormEvent } from 'react';
import type { BookingApi } from '../../api';

export function ProfilePage({ username, changePassword, onPasswordChanged }: {
  username: string;
  changePassword: BookingApi['changePassword'];
  onPasswordChanged: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const fields = new FormData(event.currentTarget);
    const newPassword = String(fields.get('new_password'));
    if (newPassword !== fields.get('confirm_password')) {
      setError('Passwords must match.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      await changePassword(String(fields.get('current_password')), newPassword);
      onPasswordChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card account-card profile-card" onSubmit={submit} aria-labelledby="profile-heading">
      <h1 id="profile-heading">Profile</h1>
      <p className="profile-username"><strong>Username</strong> {username}</p>
      <p className="account-intro">Change the password for your account.</p>
      <fieldset disabled={saving}>
        <label>Current password
          <input name="current_password" type="password" autoComplete="current-password" required maxLength={256} />
        </label>
        <label>New password
          <input name="new_password" type="password" autoComplete="new-password" required
            minLength={8} maxLength={256} placeholder="At least 8 characters" />
        </label>
        <label>Confirm new password
          <input name="confirm_password" type="password" autoComplete="new-password" required
            maxLength={256} placeholder="Repeat the new password" />
        </label>
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save password'}</button>
    </form>
  );
}
