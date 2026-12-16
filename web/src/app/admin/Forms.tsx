"use client";
import { useActionState } from "react";
import type { Settings } from "@/lib/settings";
import { login, save, type SaveState } from "./actions";

export function LoginForm() {
  const [state, act, busy] = useActionState(login, { error: "" });
  return (
    <form action={act} className="adm-form">
      <div className="field">
        <label className="mono" htmlFor="password">Password</label>
        <div className="in"><input id="password" name="password" type="password" autoComplete="current-password" required aria-describedby="login-error" /></div>
        <p id="login-error" className="adm-err" role="alert">{state.error}</p>
      </div>
      <button className="cta pri" disabled={busy}>{busy ? "Checking" : "Sign in"}</button>
    </form>
  );
}

const FIELDS = [
  { id: "ca", label: "Contract address (CA)", hint: "Shown on the home page, the token page and in the footer, with a copy button. Leave empty until $IMPRN is launched.", placeholder: "0x…" },
  { id: "x", label: "X", hint: "A link or a handle. Empty hides it.", placeholder: "https://x.com/name" },
  { id: "github", label: "GitHub", hint: "A profile or a repository. Empty hides it.", placeholder: "https://github.com/name/repo" },
] as const;

export function SettingsForm({ initial }: { initial: Settings }) {
  const [state, act, busy] = useActionState<SaveState, FormData>(save, { values: initial, errors: {}, message: "", ok: false });
  return (
    <form action={act} className="adm-form">
      {FIELDS.map((f) => (
        <div className="field" key={f.id}>
          <label className="mono" htmlFor={f.id}>{f.label}</label>
          <div className="in">
            <input key={state.values[f.id]} id={f.id} name={f.id} defaultValue={state.values[f.id]} placeholder={f.placeholder} autoComplete="off" spellCheck={false} autoCapitalize="none" aria-invalid={!!state.errors[f.id]} aria-describedby={`${f.id}-hint`} />
          </div>
          <p id={`${f.id}-hint`} className={state.errors[f.id] ? "adm-err" : "help"}>{state.errors[f.id] || f.hint}</p>
        </div>
      ))}
      <button className="cta pri" disabled={busy}>{busy ? "Saving" : "Save changes"}</button>
      <p className={state.ok ? "adm-ok" : "adm-err"} role="status">{busy ? "" : state.message}</p>
    </form>
  );
}
