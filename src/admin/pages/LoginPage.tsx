import { useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from '@/lib/router';
import { ArrowLeft, CheckCircle2, Clock, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../auth';
import { BrandMark } from '../ui/AdminLayout';
import { Input } from '@/components/ui/Field';
import { Button } from '@/components/ui/Button';
import type { ApiError } from '@/lib/api';

/** Where to go after signing in: only CRM screens on this site; anything else (or nothing) → the dashboard. */
export function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/admin') || next.startsWith('//') || next.startsWith('/admin/login')) return '/admin/dashboard';
  return next;
}

const NOTICE: Record<string, { tone: 'info' | 'ok'; icon: typeof Clock; text: string }> = {
  expired: { tone: 'info', icon: Clock, text: 'Your Session Ended After A Period Of Inactivity. Sign In Again To Continue Where You Left Off.' },
  signed_out: { tone: 'ok', icon: CheckCircle2, text: 'You Have Signed Out. See You Next Time.' },
};

/** /admin/login — the only way into the CRM. Successful sign-in lands on the dashboard (or the page that asked). */
export default function LoginPage() {
  const { user, login, ready } = useAuth();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const target = safeNext(params.get('next'));
  const notice = !error ? NOTICE[params.get('reason') ?? ''] : undefined;

  if (ready && user) return <Navigate to={target} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Enter Your Email And Password.');
      return;
    }
    setBusy(true);
    try {
      await login(email.trim(), password); // on success the redirect above takes over
    } catch (err) {
      setError((err as ApiError).message);
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="app-bg flex min-h-[100svh] flex-col px-4 py-5 font-ui text-ink sm:px-6">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between">
        <Link to="/" className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-ink-muted hover:bg-white/60 hover:text-ink">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Home
        </Link>
      </div>
      <div className="grid flex-1 place-items-center py-8">
        <div className="w-full max-w-[26rem]">
          <div className="glass-strong rounded-panel p-6 sm:p-8">
            <div className="hairline mb-6 flex flex-col items-center border-b pb-6 text-center">
              <BrandMark className="h-14 w-14 rounded-2xl" iconClassName="h-7 w-7" />
              <h1 className="mt-4 font-display text-xl font-semibold tracking-tight text-ink">Sign In To Aarna CRM</h1>
              <p className="mt-1 text-sm text-ink-muted">For Authorised Staff Only.</p>
            </div>
            {notice && (
              <p role="status" className={notice.tone === 'ok' ? 'mb-4 flex gap-2 rounded-plate border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-sm text-emerald-800' : 'mb-4 flex gap-2 rounded-plate border border-amber-200 bg-amber-50/80 px-3 py-2 text-sm text-amber-900'}>
                <notice.icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {notice.text}
              </p>
            )}
            <form onSubmit={submit} noValidate className="space-y-4" aria-describedby={error ? 'login-error' : undefined}>
              <Input label="Email" type="email" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={email} onChange={(e) => setEmail(e.target.value)} />
              <div className="relative">
                <Input label="Password" type={show ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} inputClassName="pr-11" />
                <button type="button" onClick={() => setShow((s) => !s)} className="absolute bottom-1 right-1 grid h-9 w-9 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-ink" aria-label={show ? 'Hide Password' : 'Show Password'} aria-pressed={show}>
                  {show ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
                </button>
              </div>
              {error && (
                <p id="login-error" role="alert" className="rounded-plate border border-red-200 bg-red-50/90 px-3 py-2 text-sm text-red-800">
                  {error}
                </p>
              )}
              <Button type="submit" size="lg" className="w-full" loading={busy} icon={<Lock className="h-4 w-4" aria-hidden />}>
                {busy ? 'Signing In…' : 'Sign In'}
              </Button>
              <p className="pt-1 text-center text-xs text-ink-soft">Forgot Your Password? Ask A Super Admin To Reset It In Users &amp; Roles.</p>
            </form>
          </div>
          <p className="mt-4 flex items-center justify-center gap-1.5 text-center text-[0.75rem] text-ink-soft">
            <ShieldCheck className="h-3.5 w-3.5 text-brand-600" aria-hidden />
            Encrypted Session · Locks After 5 Failed Attempts · Signs Out When Idle
          </p>
        </div>
      </div>
    </main>
  );
}
