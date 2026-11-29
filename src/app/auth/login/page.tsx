"use client";

import { useState, useEffect, Suspense, Component } from "react";
import { createClient } from "@/lib/supabase/client";
import { useSearchParams } from "next/navigation";

import Logo from "@/components/logo";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";

class LoginErrorBoundary extends Component<{ children: React.ReactNode }, { hasError: boolean; error: string | null }> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error: error.message };
  }
  componentDidCatch(error: Error) {
    console.error("LOGIN_PAGE_ERROR", error);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-surface-2 px-4">
          <div className="bg-surface rounded-2xl shadow-lg p-8 max-w-md text-center">
            <h2 className="text-xl font-medium text-fg mb-4">Something went wrong</h2>
            <p className="text-red-500 text-sm mb-6">{this.state.error}</p>
            <button
              onClick={() => window.location.reload()}
              className="px-6 py-3 rounded-xl bg-rail text-white font-medium"
            >
              Reload page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function safeErrorMessage(err: any): string {
  if (!err) return "An unexpected error occurred. Please try again.";
  if (typeof err === "string" && err.trim() !== "") return err;

  if (typeof err?.message === "string" && err.message.trim() !== "") {
    return err.message;
  }

  if (typeof err?.error_description === "string" && err.error_description.trim() !== "") {
    return err.error_description;
  }

  if (typeof err?.error === "string" && err.error.trim() !== "") {
    return err.error;
  }
  if (typeof err?.error?.message === "string" && err.error.message.trim() !== "") {
    return err.error.message;
  }
  if (typeof err?.error?.error_description === "string" && err.error.error_description.trim() !== "") {
    return err.error.error_description;
  }

  if (typeof err?.details === "string" && err.details.trim() !== "") {
    return err.details;
  }
  if (typeof err?.msg === "string" && err.msg.trim() !== "") {
    return err.msg;
  }

  try {
    const str = JSON.stringify(err);
    if (str && str !== "{}" && str !== "[]" && str !== "null" && str !== "undefined") {
      return str;
    }
  } catch {}

  return "An unexpected error occurred while signing in. Please check your credentials and try again.";
}

function EyeIcon({ visible }: { visible: boolean }) {
  if (visible) {
    return (
      <svg className="w-4 h-4 text-fg-4 hover:text-fg transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18" />
      </svg>
    );
  }
  return (
    <svg className="w-4 h-4 text-fg-4 hover:text-fg transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
    </svg>
  );
}

function LoginForm() {
  const [mode, setMode] = useState<"initial" | "subsequent">("initial");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [phone, setPhone] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [forgotCode, setForgotCode] = useState("");
  const [step, setStep] = useState<"email" | "password" | "setup_password" | "forgot_password_request" | "reset_with_code">("email");
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const supabase = createClient();
  const searchParams = useSearchParams();

  const urlError = searchParams.get("error");
  const notApprovedError =
    urlError === "not_approved"
      ? "You do not currently have access to the Corhaus Member Portal. Please contact Corhaus staff to activate your membership."
      : urlError === "staff_inactive"
      ? "Your staff account is currently inactive. Please contact your manager."
      : urlError === "auth_failed"
      ? "Google sign-in didn't work. Please try again, or use your email and password."
      : urlError === "session_missing"
      ? "Your sign-in didn't complete in this browser. Please sign in again — and if this keeps happening, reload the page to load the latest version before signing in."
      : null;

  // On mount, check if user has previously logged in on this browser
  useEffect(() => {
    try {
      const hasLoggedIn = localStorage.getItem("corhaus_has_logged_in") === "true";
      const savedEmail = localStorage.getItem("corhaus_saved_email") || "";
      if (hasLoggedIn) {
        setMode("subsequent");
        if (savedEmail) setEmail(savedEmail);
      } else {
        setMode("initial");
      }
    } catch (_) {}
  }, []);

  function goTo(next: typeof step) {
    setStep(next);
    setPassword("");
    setConfirmPassword("");
    setForgotCode("");
    setError(null);
    setInfoMsg(null);
  }

  /** Posts to a login API. Signs in when the reply includes a portal, else returns the reply. */
  async function send(path: string, body: Record<string, string>) {
    setLoading(true);
    setError(null);
    setInfoMsg(null);
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.error || "Something went wrong. Please try again.");
        return null;
      }
      if (data?.redirectUrl) {
        try {
          localStorage.setItem("corhaus_has_logged_in", "true");
          localStorage.setItem("corhaus_saved_email", email.trim().toLowerCase());
        } catch {}
        window.location.href = data.redirectUrl;
      }
      return data;
    } catch (err) {
      setError(safeErrorMessage(err));
      return null;
    } finally {
      setLoading(false);
    }
  }

  function passwordsOk() {
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Your password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return false;
    }
    if (password !== confirmPassword) {
      setError("The passwords don't match.");
      return false;
    }
    return true;
  }

  async function handleInitialSignIn(e: React.FormEvent) {
    e.preventDefault();
    const data = await send("/api/auth/check-email", { phone, email });
    if (data?.next === "set_password") {
      setStep("setup_password");
      setInfoMsg("Welcome! Set a password to finish your first login.");
    } else if (data?.next === "password") {
      setStep("password");
      setInfoMsg("Your account is already set up. Please enter your password.");
    }
  }

  async function handlePasswordLogin(e: React.FormEvent) {
    e.preventDefault();
    await send("/api/auth/login", { email, password });
  }

  async function handlePasswordSetup(e: React.FormEvent) {
    e.preventDefault();
    if (passwordsOk()) await send("/api/auth/first-login", { phone, email, password });
  }

  async function handleRequestReset(e: React.FormEvent) {
    e.preventDefault();
    const data = await send("/api/auth/forgot-password", { email });
    if (data?.message) setInfoMsg(data.message);
  }

  async function handleResetWithCode(e: React.FormEvent) {
    e.preventDefault();
    if (passwordsOk()) await send("/api/auth/reset-password", { email, code: forgotCode, password });
  }

  async function handleGoogleLogin() {
    setLoading(true);
    setError(null);
    try {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          skipBrowserRedirect: true,
        },
      });
      if (error) {
        setError(safeErrorMessage(error));
        setLoading(false);
        return;
      }
      if (data?.url) {
        window.location.href = data.url;
      } else {
        setError("Failed to get Google sign-in URL. Please try again.");
        setLoading(false);
      }
    } catch (err) {
      setError(safeErrorMessage(err));
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-2 px-4 py-6">
      <div className="w-full max-w-md mx-auto animate-fade-in max-w-[95vw] sm:max-w-md">
        <div className="text-center mb-6 sm:mb-10 flex flex-col items-center justify-center">
          <Logo href="/" variant="auto" size="lg" className="items-center text-center" />
        </div>

        <div className="bg-surface rounded-2xl shadow-lg shadow-rail/5 p-4 sm:p-8 border border-line w-full">
          <h2 className="text-xl font-medium text-fg mb-2">
            {step === "email"
              ? mode === "initial"
                ? "First-time Login"
                : "Welcome Back"
              : step === "password"
              ? "Enter Your Password"
              : step === "setup_password"
              ? "Set Your Password"
              : step === "forgot_password_request"
              ? "Forgot Password"
              : "Use a Reset Code"}
          </h2>
          <p className="text-xs text-fg-4 mb-6">
            {step === "email"
              ? mode === "initial"
                ? "Enter your phone number and email to set up your login."
                : "Sign in with your email ID and password."
              : step === "password"
              ? "Enter your password to access your dashboard."
              : step === "setup_password"
              ? "Please establish a password for your account."
              : step === "forgot_password_request"
              ? "We'll email you a link to set a new password."
              : "Ask the studio for a reset code, then enter it here with a new password."}
          </p>

          {notApprovedError && (
            <div className="mb-4 p-4 rounded-xl bg-red-500/10 border border-red-400/20 text-red-500 text-sm leading-relaxed">
              {notApprovedError}
            </div>
          )}
          {infoMsg && (
            <div className="mb-4 p-3 rounded-lg bg-accent/10 border border-accent/20 text-accent text-sm leading-relaxed">
              {infoMsg}
            </div>
          )}
          {error && (
            <div className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-400/20 text-red-500 text-sm leading-relaxed break-words">
              {error}
            </div>
          )}

          {/* ─── STEP: EMAIL (Initial vs Subsequent Mode) ────────────────────────── */}
          {step === "email" && mode === "initial" && (
            <form onSubmit={handleInitialSignIn} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-fg/70 mb-1.5">
                  Phone Number
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/[^\d+\s-]/g, ""))}
                  autoFocus
                  autoComplete="tel"
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                  placeholder="Enter 10-digit phone number"
                />
                <p className="text-[11px] text-fg-5 mt-1">
                  Members: use the number you gave the studio. Staff can leave this blank.
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-fg/70 mb-1.5">
                  Email ID <span className="text-accent">*</span>
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                  placeholder="you@example.com"
                />
                <p className="text-[11px] text-fg-5 mt-1">
                  You&apos;ll use this email to sign in from now on.
                </p>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl bg-rail text-white font-medium hover:bg-rail/90 transition-colors disabled:opacity-50 [touch-action:manipulation]"
              >
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    Checking details...
                  </span>
                ) : (
                  "Continue"
                )}
              </button>

              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setMode("subsequent");
                    setPassword("");
                    setShowPassword(false);
                    setError(null);
                    setInfoMsg(null);
                  }}
                  className="text-xs text-accent hover:text-accent-dark font-medium transition-colors"
                >
                  Already set your password? Sign in with Email &amp; Password &rarr;
                </button>
              </div>
            </form>
          )}

          {step === "email" && mode === "subsequent" && (
            <form onSubmit={handlePasswordLogin} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-fg/70 mb-1.5">
                  Email ID <span className="text-accent">*</span>
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoFocus
                  autoComplete="email"
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                  placeholder="you@example.com"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-fg/70 mb-1.5">
                  Password <span className="text-accent">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoComplete="current-password"
                    className="w-full px-4 py-3 pr-11 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                    placeholder="Enter your password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 text-fg-4 hover:text-fg focus:outline-none transition-colors"
                    tabIndex={-1}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    <EyeIcon visible={showPassword} />
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl bg-rail text-white font-medium hover:bg-rail/90 transition-colors disabled:opacity-50 [touch-action:manipulation]"
              >
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    Signing in...
                  </span>
                ) : (
                  "Sign In"
                )}
              </button>

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => {
                    goTo("reset_with_code");
                    setError(null);
                    setInfoMsg(null);
                  }}
                  className="text-xs text-accent hover:text-accent-dark font-medium"
                >
                  Forgot password?
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMode("initial");
                    setPassword("");
                    setShowPassword(false);
                    setError(null);
                    setInfoMsg(null);
                  }}
                  className="text-xs text-fg-4 hover:text-fg font-medium"
                >
                  First-time login &rarr;
                </button>
              </div>
            </form>
          )}

          {/* ─── STEP: PASSWORD (After Phone/Email Verification) ────────────────── */}
          {step === "password" && (
            <form onSubmit={handlePasswordLogin} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-fg/70 mb-1.5">Email</label>
                <input
                  type="email"
                  value={email}
                  disabled
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/30 text-fg/60 cursor-not-allowed"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-fg/70 mb-1.5">Password</label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoFocus
                    className="w-full px-4 py-3 pr-11 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                    placeholder="Enter your password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 text-fg-4 hover:text-fg focus:outline-none transition-colors"
                    tabIndex={-1}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    <EyeIcon visible={showPassword} />
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl bg-rail text-white font-medium hover:bg-rail/90 transition-colors disabled:opacity-50 [touch-action:manipulation]"
              >
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    Signing in...
                  </span>
                ) : (
                  "Sign In"
                )}
              </button>

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => {
                    goTo("reset_with_code");
                    setError(null);
                    setInfoMsg(null);
                  }}
                  className="text-xs text-accent hover:text-accent-dark font-medium"
                >
                  Forgot password?
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep("email");
                    setPassword("");
                    setShowPassword(false);
                    setError(null);
                    setInfoMsg(null);
                  }}
                  className="text-xs text-fg-4 hover:text-fg font-medium"
                >
                  &larr; Back
                </button>
              </div>
            </form>
          )}

          {/* ─── STEP: SETUP PASSWORD (First-Time Login) ───────────────────────── */}
          {step === "setup_password" && (
            <form onSubmit={handlePasswordSetup} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-fg/70 mb-1.5">Email</label>
                <input
                  type="email"
                  value={email}
                  disabled
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/30 text-fg/60 cursor-not-allowed"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-fg/70 mb-1.5">New Password</label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    autoFocus
                    className="w-full px-4 py-3 pr-11 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                    placeholder="Create a strong password (min 8 characters)"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 text-fg-4 hover:text-fg focus:outline-none transition-colors"
                    tabIndex={-1}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    <EyeIcon visible={showPassword} />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-fg/70 mb-1.5">Confirm Password</label>
                <div className="relative">
                  <input
                    type={showConfirmPassword ? "text" : "password"}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    className="w-full px-4 py-3 pr-11 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                    placeholder="Confirm your password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 text-fg-4 hover:text-fg focus:outline-none transition-colors"
                    tabIndex={-1}
                    aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                  >
                    <EyeIcon visible={showConfirmPassword} />
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl bg-rail text-white font-medium hover:bg-rail/90 transition-colors disabled:opacity-50 [touch-action:manipulation]"
              >
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    Setting password...
                  </span>
                ) : (
                  "Set Password & Enter Portal"
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setStep("email");
                  setPassword("");
                  setShowPassword(false);
                  setConfirmPassword("");
                  setShowConfirmPassword(false);
                  setError(null);
                  setInfoMsg(null);
                }}
                className="w-full text-xs text-center text-fg-4 hover:text-fg font-medium pt-1"
              >
                &larr; Back
              </button>
            </form>
          )}

          {/* Not linked yet: emails need SMTP. Once it works, point the two
              "Forgot password?" buttons at forgot_password_request. */}
          {/* ─── STEP: EMAIL A RESET LINK ───────────────────────────────────────── */}
          {step === "forgot_password_request" && (
            <form onSubmit={handleRequestReset} className="space-y-4">
              <div>
                <label htmlFor="reset-email" className="block text-sm font-medium text-fg/70 mb-1.5">Email</label>
                <input
                  id="reset-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                  placeholder="you@example.com"
                />
              </div>
              <button type="submit" disabled={loading} className="w-full py-3 rounded-xl bg-rail text-white font-medium hover:bg-rail/90 transition-colors disabled:opacity-50 [touch-action:manipulation]">
                {loading ? "Sending..." : "Email me a reset link"}
              </button>
              <div className="flex items-center justify-between pt-1">
                <button type="button" onClick={() => goTo("email")} className="text-xs text-fg-4 hover:text-fg font-medium">
                  &larr; Back to sign-in
                </button>
                <button type="button" onClick={() => goTo("reset_with_code")} className="text-xs text-accent hover:text-accent-dark font-medium">
                  I have a code from the studio
                </button>
              </div>
            </form>
          )}

          {/* ─── STEP: RESET WITH A STUDIO CODE ─────────────────────────────────── */}
          {step === "reset_with_code" && (
            <form onSubmit={handleResetWithCode} className="space-y-4">
              <div>
                <label htmlFor="reset-email" className="block text-sm font-medium text-fg/70 mb-1.5">Email</label>
                <input
                  id="reset-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                  placeholder="you@example.com"
                />
              </div>
              <div>
                <label htmlFor="reset-code" className="block text-sm font-medium text-fg/70 mb-1.5">Reset code</label>
                <input
                  id="reset-code"
                  type="text"
                  value={forgotCode}
                  onChange={(e) => setForgotCode(e.target.value.toUpperCase())}
                  required
                  maxLength={9}
                  autoComplete="one-time-code"
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent text-center tracking-widest font-mono"
                  placeholder="XXXX-XXXX"
                />
              </div>
              <div>
                <label htmlFor="reset-password" className="block text-sm font-medium text-fg/70 mb-1.5">New password</label>
                <input
                  id="reset-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={MIN_PASSWORD_LENGTH}
                  autoComplete="new-password"
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label htmlFor="reset-confirm" className="block text-sm font-medium text-fg/70 mb-1.5">Confirm password</label>
                <input
                  id="reset-confirm"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  minLength={MIN_PASSWORD_LENGTH}
                  autoComplete="new-password"
                  className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all focus:outline-none focus:border-accent"
                />
              </div>
              <button type="submit" disabled={loading} className="w-full py-3 rounded-xl bg-rail text-white font-medium hover:bg-rail/90 transition-colors disabled:opacity-50 [touch-action:manipulation]">
                {loading ? "Saving..." : "Set new password"}
              </button>
              <button type="button" onClick={() => goTo("email")} className="w-full text-xs text-center text-fg-4 hover:text-fg font-medium pt-1">
                &larr; Back
              </button>
            </form>
          )}

          {/* ─── ALTERNATIVE SIGN-IN (GOOGLE) ──────────────────────────────────── */}
          {step === "email" && (
            <>
              <div className="relative my-6">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-line" />
                </div>
                <div className="relative flex justify-center text-sm">
                  <span className="bg-surface px-3 text-fg-5">or</span>
                </div>
              </div>

              <button
                onClick={handleGoogleLogin}
                disabled={loading}
                className="w-full py-3 rounded-xl border border-line bg-surface text-fg font-medium hover:bg-surface-2/50 transition-colors flex items-center justify-center gap-3 disabled:opacity-50 [touch-action:manipulation]"
              >
                {loading ? (
                  <span className="flex items-center gap-2">
                    <span className="w-4 h-4 border-2 border-fg/30 border-t-accent rounded-full animate-spin" />
                    Signing in...
                  </span>
                ) : (
                  <span className="flex items-center justify-center gap-3">
                    <svg className="w-5 h-5" viewBox="0 0 24 24">
                      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
                      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
                      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
                    </svg>
                    Continue with Google
                  </span>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <LoginErrorBoundary>
      <Suspense fallback={
        <div className="min-h-screen flex items-center justify-center bg-surface-2">
          <div className="w-8 h-8 border-2 border-accent/30 border-t-text-gold rounded-full animate-spin" />
        </div>
      }>
        <LoginForm />
      </Suspense>
    </LoginErrorBoundary>
  );
}
