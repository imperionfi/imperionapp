"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { signedIn, signIn, signOut } from "@/lib/auth";
import { parseSettings, saveSettings, type Field, type Settings } from "@/lib/settings";

export type LoginState = { error: string };
export type SaveState = { values: Settings; errors: Partial<Record<Field, string>>; message: string; ok: boolean };

const text = (f: FormData, k: string) => { const v = f.get(k); return typeof v === "string" ? v.slice(0, 300) : ""; };

export async function login(_: LoginState, form: FormData): Promise<LoginState> {
  const r = await signIn(text(form, "password"));
  if (r === "wrong") return { error: "That password is not right." };
  if (r === "wait") return { error: "Too many attempts. Try again in 15 minutes." };
  if (r === "closed") return { error: "No admin password is set on this server." };
  redirect("/admin");
}

export async function logout(): Promise<void> {
  await signOut();
  redirect("/admin");
}

export async function save(_: SaveState, form: FormData): Promise<SaveState> {
  const typed: Settings = { ca: text(form, "ca"), x: text(form, "x"), github: text(form, "github") };
  if (!(await signedIn())) return { values: typed, errors: {}, ok: false, message: "Your session has ended. Reload the page and sign in again." };
  const { value, errors } = parseSettings(typed);
  if (Object.keys(errors).length) return { values: typed, errors, ok: false, message: "Nothing was saved. Fix the fields marked above." };
  try {
    await saveSettings(value);
  } catch (e) {
    console.error("admin: could not save settings", e);
    return { values: typed, errors: {}, ok: false, message: "The server could not write the settings file. Check that its folder is writable." };
  }
  revalidatePath("/", "layout");
  return { values: value, errors: {}, ok: true, message: "Saved. The site shows the new values now." };
}
