import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE, request, tokens } from '../api/http';

/** BlueStar sign-in entry: the backend sets the PKCE cookie and redirects to auth.bluestar.games. */
export const blueStarLoginUrl = (next = '/dashboard') => `${API_BASE}/auth/bluestar?next=${encodeURIComponent(next)}`;

/**
 * /auth/callback: auth.bluestar.games sends the browser back here with `#code=…&state=…` (or `#auth_error=…`).
 * The code goes to the backend, which exchanges it, signs the user in (refresh cookie + access token) and, on a first
 * sign-in, makes their personal workspace. Then the app is loaded again as a signed-in user.
 */
export function BlueStarCallbackPage() {
  const [error, setError] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice; a code works once
    started.current = true;
    const p = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    history.replaceState(null, '', window.location.pathname); // keep the code out of the address bar and history
    const code = p.get('code');
    if (!code) {
      setError(p.get('auth_error') ? `BlueStar 로그인에 실패했어요 (${p.get('auth_error')})` : '로그인 정보가 없어요. 다시 로그인해 주세요');
      return;
    }
    request<{ accessToken: string; next?: string }>('/auth/bluestar/finish', { method: 'POST', body: { code, state: p.get('state') }, quiet: true })
      .then((r) => {
        tokens.set(r.accessToken, true);
        localStorage.setItem('agent-task.authed', '1');
        const next = r.next && r.next.startsWith('/') && !r.next.startsWith('//') ? r.next : '/dashboard';
        window.location.replace(next);
      })
      .catch((e: Error) => setError(e.message || 'BlueStar 로그인에 실패했어요'));
  }, []);

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}>
      {error ? (
        <div>
          <p style={{ marginBottom: 12 }}>{error}</p>
          <Link to="/login">로그인 화면으로</Link>
        </div>
      ) : (
        <p>BlueStar 계정으로 로그인하는 중…</p>
      )}
    </div>
  );
}
