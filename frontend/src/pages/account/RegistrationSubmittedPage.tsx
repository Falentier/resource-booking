export function RegistrationSubmittedPage({ onBack }: { onBack: () => void }) {
  return (
    <section className="card account-card" aria-labelledby="request-submitted">
      <div role="status">
        <h1 id="request-submitted">Request submitted</h1>
        <p className="account-intro">Your account is pending administrator approval.</p>
      </div>
      <button className="primary" onClick={onBack}>Back to sign in</button>
    </section>
  );
}
