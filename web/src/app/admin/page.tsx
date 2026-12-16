import { PageHead } from "@/components/PageHead";
import { adminReady, signedIn } from "@/lib/auth";
import { getBurns } from "@/lib/data";
import { getSettings } from "@/lib/settings";
import { logout } from "./actions";
import { LoginForm, SettingsForm } from "./Forms";

export const metadata = { title: "Admin", robots: { index: false, follow: false } };

export default async function Admin() {
  const open = await signedIn();
  const settings = open ? await getSettings() : null;
  const engineToken = open ? (await getBurns()).token : null;
  const differs = settings?.ca && engineToken && settings.ca.toLowerCase() !== engineToken.toLowerCase();
  return (
    <div className="app">
      <main id="main" className="pg plate adm">
        <div className="pg-in">
          <PageHead kicker="Admin" side={open ? "Signed in" : "Owner only"} title={open ? "Site settings" : "Sign in"} />
          {differs ? <p className="adm-err">The burn contract uses another token: {engineToken}. Check the address below.</p> : null}
          {settings ? (
            <>
              <SettingsForm initial={settings} />
              <form action={logout}><button className="lnk adm-out">Sign out</button></form>
            </>
          ) : adminReady() ? <LoginForm /> : <p className="deck">No admin password is set on this server. Run npm run admin:password, then restart the site.</p>}
        </div>
      </main>
    </div>
  );
}
