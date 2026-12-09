import { useState, type FormEvent } from 'react';
import { ApiError, register, signIn, type Role } from '../../api';
import { Brand } from '../../components/Brand';
import { CreateRenterAccountPage } from './CreateRenterAccountPage';
import { RegistrationSubmittedPage } from './RegistrationSubmittedPage';
import { SignInPage } from './SignInPage';

export function AccountEntry({ onSignIn, expired, passwordChanged }: {
  onSignIn: (token: string, username: string, role: Role, email?: string) => void;
  expired: boolean;
  passwordChanged: boolean;
}) {
  const [page, setPage] = useState<'sign-in' | 'register' | 'submitted'>('sign-in');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  function navigate(next: typeof page) {
    setError('');
    setFieldErrors({});
    setPage(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const fields = new FormData(event.currentTarget);
    const form = event.currentTarget;
    const password = String(fields.get('password'));
    setFieldErrors({});
    if (page === 'register' && password !== fields.get('confirm_password')) {
      setError('Check the highlighted field.');
      setFieldErrors({ confirm_password: 'Passwords must match.' });
      (form.elements.namedItem('confirm_password') as HTMLInputElement | null)?.focus();
      return;
    }
    setPending(true);
    setError('');
    try {
      if (page === 'register') {
        await register({
          employee_id: String(fields.get('employee_id')).trim(),
          national_id: String(fields.get('national_id')),
          phone: String(fields.get('phone')).trim(),
          email: String(fields.get('email')).trim(),
          password,
        });
        navigate('submitted');
      } else {
        const result = await signIn(String(fields.get('username')).trim(), password);
        onSignIn(result.access_token, result.username, result.role, result.email);
      }
    } catch (err) {
      if (page === 'register' && err instanceof ApiError && err.fieldErrors && Object.keys(err.fieldErrors).length) {
        setFieldErrors(err.fieldErrors);
        setError('Check the highlighted fields.');
      } else {
        setError((err as Error).message);
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="account-entry">
      <header className="account-brand"><Brand /><span>Rooms &amp; Equipment</span></header>
      <div className="account-entry-content">
        {page === 'submitted' ? <RegistrationSubmittedPage onBack={() => navigate('sign-in')} /> :
          page === 'register' ? <CreateRenterAccountPage pending={pending} error={error} fieldErrors={fieldErrors}
            onSubmit={submit} onBack={() => navigate('sign-in')} /> :
          <SignInPage pending={pending} error={error} expired={expired} passwordChanged={passwordChanged}
            onSubmit={submit} onRegister={() => navigate('register')} />}
      </div>
    </main>
  );
}
