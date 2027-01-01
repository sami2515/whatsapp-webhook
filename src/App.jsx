import { useCallback, useEffect, useState } from 'react';
import ChatDashboard from './components/ChatDashboard';
import { errorText, getSession, storePassword } from './services/whatsapp';
import './App.css';

export default function App() {
  const [session, setSession] = useState({ state: 'checking' });
  const [busy, setBusy] = useState(false);

  const check = useCallback(async (candidate, signal) => {
    try {
      const result = await getSession(candidate, signal);
      if (signal?.aborted) return;
      if (typeof result?.passwordRequired !== 'boolean') {
        setSession({ state: 'offline', error: 'The API returned an unexpected page. Refresh and complete hosting sign-in if prompted.' });
        return;
      }
      if (candidate !== undefined) storePassword(candidate);
      setSession({ state: 'ready', passwordRequired: result.passwordRequired });
    } catch (error) {
      if (signal?.aborted) return;
      const backendMessage = error.response?.data?.error;
      if (error.response?.status === 401 && backendMessage === 'Enter your dashboard password.') {
        storePassword('');
        setSession({ state: 'locked', error: candidate ? 'That password was not accepted.' : '' });
      } else if (error.response?.status === 401) {
        setSession({ state: 'offline', error: 'The hosting provider blocked the API request. Refresh the page and complete the hosting sign-in.' });
      } else {
        setSession({ state: 'offline', error: errorText(error, 'Unable to reach TestTayar Admin.') });
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => check(undefined, controller.signal), 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [check]);

  if (session.state === 'ready') return <ChatDashboard onLogout={session.passwordRequired ? () => {
    storePassword('');
    setSession({ state: 'locked' });
  } : undefined} />;

  return <main className="login-container">
    <form className="login-form" method="post" onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const candidate = session.state === 'locked' ? new FormData(event.currentTarget).get('password') : undefined;
      setBusy(true);
      await check(typeof candidate === 'string' ? candidate : undefined);
      setBusy(false);
    }}>
      <h1>TestTayar Admin</h1>
      <p>Staff access to the TestTayar WhatsApp inbox.</p>
      {session.state === 'checking' && <p role="status">Connecting to your workspace…</p>}
      {session.state === 'locked' && <label className="login-password">
        TestTayar dashboard password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>}
      {session.error && <p className="error-text" role="alert">{session.error}</p>}
      {session.state !== 'checking' && <button disabled={busy}>{busy ? 'Connecting…' : session.state === 'locked' ? 'Sign in' : 'Try again'}</button>}
    </form>
  </main>;
}
