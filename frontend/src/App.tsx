import { useCallback, useState } from 'react';
import { AccountEntry } from './pages/account/AccountEntry';
import { AdminWorkspace } from './workspaces/AdminWorkspace';
import { RenterWorkspace } from './workspaces/RenterWorkspace';
import type { Session } from './workspaces/session';

export function App() {
  const [{ session, expired, passwordChanged }, setAuth] = useState<{
    session?: Session; expired: boolean; passwordChanged?: boolean;
  }>({ expired: false });
  const expire = useCallback((token: string) => {
    setAuth((current) => current.session?.token === token ? { expired: true } : current);
  }, []);

  function signOut() {
    setAuth({ expired: false });
  }

  if (!session) return <AccountEntry expired={expired} passwordChanged={Boolean(passwordChanged)} onSignIn={(token, username, role, email) => {
    setAuth({ session: { token, username, role, email }, expired: false });
  }} />;
  function onPasswordChanged(token: string) {
    setAuth((current) => current.session?.token === token ? { expired: false, passwordChanged: true } : current);
  }
  if (session.role === 'admin') return <AdminWorkspace key={session.token} session={session}
    onExpire={expire} onSignOut={signOut} onPasswordChanged={() => onPasswordChanged(session.token)} />;
  return <RenterWorkspace key={session.token} session={session} onExpire={expire} onSignOut={signOut}
    onPasswordChanged={() => onPasswordChanged(session.token)} />;
}
