import { useCallback, useEffect, useState } from 'react';
import ChatDashboard from './components/ChatDashboard';
import { errorText, getSession, storePassword } from './services/whatsapp';
import './App.css';

export default function App() {
  const [session, setSession] = useState({ state: 'checking' });
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);

  const check = useCallback(async (candidate, signal) => {
    try {
      const result = await getSession(candidate, signal);
      if (signal?.aborted) return;
      if (candidate !== undefined) storePassword(candidate);
      setSession({ state: 'ready', passwordRequired: result.passwordRequired });
    } catch (error) {
      if (signal?.aborted) return;
      if (error.response?.status === 401) {
        storePassword('');
        setSession({ state: 'locked', error: candidate ? 'That password was not accepted.' : '' });
      } else {
        setSession({ state: 'offline', error: errorText(error, 'Unable to reach WhatsApp Live.') });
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
    <form className="login-form" onSubmit={async event => {
      event.preventDefault();
      setBusy(true);
      await check(session.state === 'locked' ? input : undefined);
      setInput('');
      setBusy(false);
    }}>
      <h2>WhatsApp Live</h2>
      {session.state === 'checking' && <p>Connecting to your workspace…</p>}
      {session.state === 'locked' && <input aria-label="Dashboard password" type="password" autoComplete="current-password" placeholder="Dashboard password" value={input} onChange={event => setInput(event.target.value)} required />}
      {session.error && <p className="error-text" role="alert">{session.error}</p>}
      {session.state !== 'checking' && <button disabled={busy}>{busy ? 'Connecting…' : session.state === 'locked' ? 'Sign in' : 'Try again'}</button>}
    </form>
  </main>;
}
