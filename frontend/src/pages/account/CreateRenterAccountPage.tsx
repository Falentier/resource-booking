import type { FormEvent } from 'react';

const registrationFields = [
  { name: 'employee_id', label: 'Employee ID', hint: 'Use the ID assigned by your employer. Up to 32 letters, digits, or internal hyphens.', placeholder: 'EMP-001', maxLength: 32 },
  { name: 'national_id', label: 'Thai national ID', hint: 'Enter the 13 digits on your ID card, without spaces or hyphens. The last digit is checked.', inputMode: 'numeric', autoComplete: 'off', maxLength: 13 },
  { name: 'phone', label: 'Phone number', hint: 'Enter a 9- or 10-digit Thai number starting with 0. If you use +66, omit the first 0.', placeholder: '08X XXX XXXX', type: 'tel', autoComplete: 'tel', maxLength: 32 },
  { name: 'email', label: 'Email', hint: 'Use the email address you will sign in with after approval.', placeholder: 'you@example.com', type: 'email', autoComplete: 'email', maxLength: 254 },
  { name: 'password', label: 'Password', hint: 'Use 8 to 256 characters.', type: 'password', autoComplete: 'new-password', maxLength: 256 },
  { name: 'confirm_password', label: 'Confirm password', hint: 'Enter the same password again.', type: 'password', autoComplete: 'new-password', maxLength: 256 },
] as const;

export function CreateRenterAccountPage({ pending, error, fieldErrors, onSubmit, onBack }: {
  pending: boolean;
  error: string;
  fieldErrors: Record<string, string>;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onBack: () => void;
}) {
  return (
    <form className="card account-card" aria-labelledby="account-heading" onSubmit={onSubmit} noValidate>
      <h1 id="account-heading">Create a renter account</h1>
      <p className="account-intro">An administrator reviews your request before you can sign in.</p>
      <fieldset disabled={pending}>
        {registrationFields.map(({ name, label, hint, ...attributes }) => {
          const id = `registration-${name}`;
          const problem = fieldErrors[name];
          return <div className="registration-field" key={name}>
            <label htmlFor={id}>{label}</label>
            <input id={id} name={name} {...attributes} required aria-invalid={Boolean(problem)}
              aria-describedby={`${id}-hint${problem ? ` ${id}-error` : ''}`} />
            <small id={`${id}-hint`}>{hint}</small>
            {problem && <p id={`${id}-error`} className="registration-field-error">{problem}</p>}
          </div>;
        })}
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="account-actions">
        <button className="primary" disabled={pending}>{pending ? 'Submitting…' : 'Submit request'}</button>
        <button type="button" disabled={pending} onClick={onBack}>Back to sign in</button>
      </div>
    </form>
  );
}
