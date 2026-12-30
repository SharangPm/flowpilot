import { useEffect, useState, useCallback } from 'react';

const api = async (path, { method = 'GET', body, token } = {}) => {
  const res = await fetch(path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
};
const scoreColor = (s) => (s == null ? '#94a3b8' : s >= 80 ? '#34d399' : s >= 60 ? '#fbbf24' : '#f87171');
function ScoreRing({ score, size = 92 }) {
  const r = (size - 12) / 2, c = 2 * Math.PI * r, filled = score == null ? 0 : (score / 100) * c;
  return (<div className="ring" style={{ width: size, height: size }}>
    <svg width={size} height={size}><circle cx={size/2} cy={size/2} r={r} className="ring-bg" />
      <circle cx={size/2} cy={size/2} r={r} className="ring-fg" stroke={scoreColor(score)} strokeDasharray={`${filled} ${c}`} /></svg>
    <div className="ring-num" style={{ color: scoreColor(score) }}>{score ?? '—'}</div></div>);
}

export default function App() {
  const [auth, setAuth] = useState(() => { try { return JSON.parse(localStorage.getItem('flowpilot-auth')); } catch { return null; } });
  const [view, setView] = useState('dashboard');
  const [plans, setPlans] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [testCard, setTestCard] = useState(null);
  const [websites, setWebsites] = useState([]);
  const [selected, setSelected] = useState(null);
  const [runs, setRuns] = useState([]);
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({ name: '', email: 'demo@flowpilot.demo', password: 'Demo123!' });
  const [authMode, setAuthMode] = useState('login');
  const [resetToken, setResetToken] = useState('');
  const [newSite, setNewSite] = useState({ url: '', schedule: 'daily' });
  const [card, setCard] = useState('4242 4242 4242 4242');
  const token = auth?.accessToken;
  const user = auth?.user;

  const saveAuth = (data) => { setAuth(data); localStorage.setItem('flowpilot-auth', JSON.stringify(data)); };
  const flash = (msg) => { setNotice(msg); setError(''); setTimeout(() => setNotice(''), 5000); };
  const fail = (e) => setError(e.message);

  useEffect(() => { api('/api/plans').then((d) => { setPlans(d.plans); setSchedules(d.schedules); setTestCard(d.testCard); }).catch(() => {}); }, []);
  const loadSites = useCallback(async () => {
    if (!token) return;
    const d = await api('/api/websites', { token }); setWebsites(d.websites);
  }, [token]);
  useEffect(() => { loadSites().catch(fail); }, [loadSites]);
  const loadDetail = useCallback(async (id) => {
    const d = await api(`/api/websites/${id}`, { token });
    setSelected(d.website); setRuns(d.runs);
    return d.runs;
  }, [token]);
  // Poll while an audit is queued/running so results appear live.
  useEffect(() => {
    if (!selected || !runs.some((r) => ['queued', 'running'].includes(r.status))) return;
    const t = setInterval(() => loadDetail(selected.id).then(() => loadSites()).catch(() => {}), 2500);
    return () => clearInterval(t);
  }, [selected, runs, loadDetail, loadSites]);

  async function submitAuth(e) {
    e.preventDefault(); setLoading(true); setError('');
    try {
      if (authMode === 'forgot') {
        const d = await api('/api/auth/forgot-password', { method: 'POST', body: { email: form.email } });
        flash(d.message); if (d.demoResetToken) { setResetToken(d.demoResetToken); setAuthMode('reset'); }
      } else if (authMode === 'reset') {
        const d = await api('/api/auth/reset-password', { method: 'POST', body: { token: resetToken, password: form.password } });
        flash(d.message); setAuthMode('login');
      } else {
        const d = await api(`/api/auth/${authMode}`, { method: 'POST', body: form });
        saveAuth(d); flash(`Welcome${authMode === 'signup' ? ' to FlowPilot' : ' back'}, ${d.user.name}!`);
      }
    } catch (err) { fail(err); } finally { setLoading(false); }
  }
  async function logout() {
    try { await api('/api/auth/logout', { method: 'POST', body: { refreshToken: auth.refreshToken } }); } catch { /* ignore */ }
    setAuth(null); localStorage.removeItem('flowpilot-auth'); setWebsites([]); setSelected(null);
  }
  async function addSite(e) {
    e.preventDefault(); setLoading(true); setError('');
    const optimistic = { id: `tmp-${Date.now()}`, url: newSite.url, name: newSite.url, schedule: newSite.schedule, paused: false, latestScore: null, runCount: 0, pending: true };
    setWebsites((w) => [optimistic, ...w]);
    try {
      const d = await api('/api/websites', { method: 'POST', token, body: newSite });
      flash(d.message); setNewSite({ url: '', schedule: 'daily' });
      await loadSites(); setView('detail'); await loadDetail(d.website.id);
    } catch (err) { setWebsites((w) => w.filter((x) => x.id !== optimistic.id)); fail(err); }
    finally { setLoading(false); }
  }
  async function checkout(planId) {
    setLoading(true); setError('');
    try {
      const d = await api('/api/billing/checkout', { method: 'POST', token, body: { plan: planId, cardNumber: card } });
      saveAuth({ ...auth, user: d.user }); flash(d.message); await loadSites();
    } catch (err) { fail(err); } finally { setLoading(false); }
  }
  async function patchSite(id, body) {
    try { await api(`/api/websites/${id}`, { method: 'PATCH', token, body }); await loadSites(); if (selected?.id === id) await loadDetail(id); }
    catch (err) { fail(err); }
  }
  async function runNow(id) {
    try { const d = await api(`/api/websites/${id}/run`, { method: 'POST', token }); flash(d.message); await loadDetail(id); }
    catch (err) { fail(err); }
  }
  async function loadUsers() {
    try { const d = await api('/api/admin/users', { token }); setUsers(d.users); } catch (err) { fail(err); }
  }
  const latestRun = runs.find((r) => r.status === 'completed');
  const activeRun = runs.find((r) => ['queued', 'running'].includes(r.status));

  if (!user) return (
    <div className="shell"><div className="aurora" />
      <header className="hero"><div className="logo">✈ FlowPilot</div>
        <h1>Your website, audited on autopilot.</h1>
        <p>FlowPilot crawls your site on a schedule, scores SEO, speed and accessibility, and turns the report into clear AI improvement suggestions.</p></header>
      <main className="card auth-card">
        <div className="tabs">{['login', 'signup', 'forgot'].map((m) => <button key={m} className={authMode === m ? 'tab active' : 'tab'} onClick={() => setAuthMode(m)}>{m === 'forgot' ? 'Forgot password' : m}</button>)}</div>
        {error && <div className="alert error">{error}</div>}{notice && <div className="alert ok">{notice}</div>}
        <form onSubmit={submitAuth}>
          {authMode === 'signup' && <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder="Your name" /></label>}
          {authMode !== 'reset' && <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>}
          {authMode === 'reset' && <label>Reset token (mock email)<input value={resetToken} onChange={(e) => setResetToken(e.target.value)} required /></label>}
          {authMode !== 'forgot' && <label>{authMode === 'reset' ? 'New password' : 'Password'}<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={8} /></label>}
          <button className="primary" disabled={loading}>{loading ? 'Please wait…' : authMode === 'login' ? 'Log in' : authMode === 'signup' ? 'Create free account' : authMode === 'forgot' ? 'Send reset link' : 'Reset password'}</button>
        </form>
        <p className="muted">Demo account is pre-filled (Pro plan). Admin: admin@flowpilot.demo / Admin123!</p>
        <div className="plan-strip">{plans.map((p) => <div key={p.id} className="mini-plan"><strong>{p.name}</strong><span>{p.maxWebsites} site(s) · every {p.minIntervalMinutes >= 1440 ? 'day' : `${p.minIntervalMinutes} min`}{p.aiSuggestions ? ' · AI suggestions' : ''}</span></div>)}</div>
      </main>
    </div>);

  return (
    <div className="shell"><div className="aurora" />
      <header className="topbar"><div className="logo">✈ FlowPilot</div>
        <nav>{['dashboard', 'billing', ...(user.role === 'admin' ? ['admin'] : [])].map((v) =>
          <button key={v} className={view === v ? 'tab active' : 'tab'} onClick={() => { setView(v); if (v === 'admin') loadUsers(); }}>{v}</button>)}</nav>
        <div className="user-chip"><span>{user.name} · <b className="plan-badge">{user.plan}</b></span><button onClick={logout}>Log out</button></div>
      </header>
      {error && <div className="alert error">{error}</div>}{notice && <div className="alert ok">{notice}</div>}

      {view === 'dashboard' && <main>
        <section className="card"><h2>Add a website</h2>
          <p className="muted">Real, live, public sites only — FlowPilot verifies the domain and makes a test request before saving. Plan limits are enforced on the server.</p>
          <form className="row" onSubmit={addSite}>
            <input className="grow" placeholder="https://your-website.com" value={newSite.url} onChange={(e) => setNewSite({ ...newSite, url: e.target.value })} required />
            <select value={newSite.schedule} onChange={(e) => setNewSite({ ...newSite, schedule: e.target.value })}>
              {schedules.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
            <button className="primary" disabled={loading}>{loading ? 'Verifying…' : 'Add & audit'}</button>
          </form></section>
        <section className="grid">
          {websites.length === 0 && <div className="card empty">No websites yet. Add your first site above — the first audit starts immediately in the background.</div>}
          {websites.map((w) => <article key={w.id} className="card site-card">
            <ScoreRing score={w.latestScore} size={76} />
            <div className="grow"><h3>{w.name}</h3><p className="muted break">{w.url}</p>
              <p className="muted">{w.pending ? 'Verifying…' : `${w.schedule} · ${w.runCount} run(s)${w.paused ? ' · ⏸ paused (plan limit)' : ''}`}</p>
              {!w.pending && <div className="row">
                <button onClick={() => { setView('detail'); loadDetail(w.id).catch(fail); }}>Report</button>
                <button onClick={() => patchSite(w.id, { paused: !w.paused })}>{w.paused ? 'Resume' : 'Pause'}</button>
                <button className="danger" onClick={async () => { await api(`/api/websites/${w.id}`, { method: 'DELETE', token }); loadSites(); }}>Delete</button>
              </div>}
            </div></article>)}
        </section></main>}

      {view === 'detail' && selected && <main>
        <button onClick={() => setView('dashboard')}>← All websites</button>
        <section className="card detail-head"><ScoreRing score={latestRun?.report?.overallScore} />
          <div className="grow"><h2>{selected.name}</h2><p className="muted break">{selected.url}</p>
            <p className="muted">Schedule: {selected.schedule}{selected.paused ? ' · paused' : ''} · Next run: {selected.nextRunAt ? new Date(selected.nextRunAt).toLocaleString() : '—'}</p>
            <div className="row">
              <select value={selected.schedule} onChange={(e) => patchSite(selected.id, { schedule: e.target.value })}>
                {schedules.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
              <button className="primary" onClick={() => runNow(selected.id)} disabled={Boolean(activeRun)}>{activeRun ? `Audit ${activeRun.status}…` : 'Run audit now'}</button>
            </div></div></section>
        {activeRun && <div className="alert ok">Background audit is {activeRun.status} — this page refreshes automatically.</div>}
        {latestRun?.report && <>
          <section className="grid cats">{Object.entries(latestRun.report.categoryScores).map(([k, v]) =>
            <div key={k} className="card cat"><span>{k.replace(/([A-Z])/g, ' $1')}</span><strong style={{ color: scoreColor(v) }}>{v}</strong>
              <div className="bar"><div style={{ width: `${v}%`, background: scoreColor(v) }} /></div></div>)}</section>
          <section className="card"><h3>Checks · {latestRun.report.pagesCrawled} page(s) crawled</h3>
            <div className="checks">{Object.entries(latestRun.report.checks).map(([k, v]) =>
              <div key={k}><span>{k}</span><b>{typeof v === 'boolean' ? (v ? '✓ yes' : '✗ no') : String(v ?? '—')}</b></div>)}</div></section>
          <section className="card"><h3>Issues ({latestRun.report.issues.length})</h3>
            {latestRun.report.issues.length === 0 && <p className="muted">No issues found. 🎉</p>}
            {latestRun.report.issues.map((i, idx) => <div key={idx} className="issue"><span className={`sev ${i.severity}`}>{i.severity}</span><div><b>{i.message}</b><p className="muted break">{i.category} · {i.page}</p></div></div>)}
          </section>
          <section className="card"><h3>AI suggestions {latestRun.aiSource ? <span className="muted">via {latestRun.aiSource}</span> : ''}</h3>
            {!latestRun.suggestions && <p className="muted">AI suggestions are a Pro/Business feature. <button onClick={() => setView('billing')}>Upgrade</button></p>}
            {(latestRun.suggestions || []).map((s, idx) => <div key={idx} className="suggestion">
              <span className={`sev ${s.priority}`}>{s.priority}</span><div><b>{s.title}</b><p>{s.detail}</p><p className="muted">Based on: {s.basedOn}</p></div></div>)}
          </section></>}
        <section className="card"><h3>Run history</h3>
          {runs.length === 0 && <p className="muted">No runs yet.</p>}
          {runs.map((r) => <div key={r.id} className="run-row"><span className={`status ${r.status}`}>{r.status}</span>
            <span>{r.trigger} · attempt {r.attempts}</span><span className="muted">{r.finishedAt ? new Date(r.finishedAt).toLocaleString() : '—'}</span>
            <b style={{ color: scoreColor(r.report?.overallScore) }}>{r.report?.overallScore ?? ''}</b>
            {r.error && <span className="muted break">{r.error}</span>}</div>)}
        </section></main>}

      {view === 'billing' && <main>
        <section className="card"><h2>Billing & plan</h2>
          <p className="muted">Mock gateway in test mode. Subscription state syncs through signed webhooks — exactly like Stripe/Razorpay test mode. {testCard?.note}</p>
          <label>Test card number<input value={card} onChange={(e) => setCard(e.target.value)} /></label></section>
        <section className="grid">{plans.map((p) => <article key={p.id} className={`card plan-card ${user.plan === p.id ? 'current' : ''}`}>
          <h3>{p.name}</h3><div className="price">₹{p.priceInr}<span>/mo</span></div>
          <ul><li>{p.maxWebsites} website(s)</li><li>Fastest schedule: every {p.minIntervalMinutes >= 1440 ? 'day' : `${p.minIntervalMinutes} minutes`}</li>
            <li>{p.aiSuggestions ? 'AI suggestions included' : 'Audit report only'}</li>{p.priority > 1 && <li>Priority in the job queue</li>}</ul>
          <button className="primary" disabled={loading || user.plan === p.id} onClick={() => checkout(p.id)}>
            {user.plan === p.id ? 'Current plan' : p.priceInr === 0 ? 'Downgrade to Free' : `Pay ₹${p.priceInr} (test)`}</button>
        </article>)}</section>
        <p className="muted">Downgrading pauses excess websites (oldest stay active) and slows schedules to the new plan minimum. Nothing is deleted.</p>
      </main>}

      {view === 'admin' && <main><section className="card"><h2>Admin — users</h2>
        {users.map((u) => <div key={u.id} className="run-row"><b>{u.name}</b><span className="muted">{u.email}</span>
          <span className="plan-badge">{u.plan}</span><span>{u.websiteCount} site(s)</span><span>{u.disabled ? '🚫 disabled' : 'active'}</span>
          {u.id !== user.id && <button onClick={async () => { await api(`/api/admin/users/${u.id}`, { method: 'PATCH', token, body: { disabled: !u.disabled } }); loadUsers(); }}>{u.disabled ? 'Enable' : 'Disable'}</button>}
        </div>)}</section></main>}
      <footer className="muted center">FlowPilot · MERN subscription SaaS · audits run as background jobs, never inside a request</footer>
    </div>);
}
