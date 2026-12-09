import type { FormEvent } from 'react';

export function SignInPage({ expired, passwordChanged, pending, error, onSubmit, onRegister }: {
  expired: boolean;
  passwordChanged: boolean;
  pending: boolean;
  error: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onRegister: () => void;
}) {
  return (
    <form className="card account-card" aria-labelledby="account-heading" onSubmit={onSubmit}>
      <h1 id="account-heading">Sign in</h1>
      <p className="account-intro">Use your email or existing username.</p>
      {expired && <p className="notice" role="status">Your session expired. Sign in to continue.</p>}
      {passwordChanged && <p className="notice" role="status">Password updated. Sign in with your new password.</p>}
      <fieldset disabled={pending}>
        <label>Email or username
          <input name="username" autoComplete="username" required maxLength={254} placeholder="you@example.com" />
        </label>
        <label>Password
          <input name="password" type="password" autoComplete="current-password" required maxLength={256} />
        </label>
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="account-actions">
        <button className="primary" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
        <button type="button" disabled={pending} onClick={onRegister}>Create an account</button>
      </div>
    </form>
  );
}
