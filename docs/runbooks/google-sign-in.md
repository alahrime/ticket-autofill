# Runbook: Google sign-in setup

For the owner. `<domain>` is Myopic's domain, `<slug>` a shop's short name and `<email>` a person's Google email: fill them in as you go, and keep real values, the client secrets above all, out of the repository.

Google Cloud project: `project-3f85b98c-f4ef-42f2-9a6`. Sign in to <https://console.cloud.google.com> and pick that project. The consent screen is under **Google Auth Platform** (older consoles: **APIs & Services > OAuth consent screen**). Google renames these screens from time to time.

## Before you start

- You own `<domain>` and have verified it in Google Search Console with the same Google account as the project.
- `https://app.<domain>/` shows the sign-in screen and `https://app.<domain>/privacy` the privacy page.
- A lawyer has checked the privacy page (`web/privacy.html`) and its `<company name>`, `<domain>`, `<hosting provider>` and `<privacy contact email>` are filled in in the deployed copy that `https://app.<domain>/privacy` serves. Never in the repository: it holds no real domain or email.
- Myopic's own logo has replaced the placeholder in `web/brand/` (see its `README.md`).

## 1. The consent screen

1. **Audience:** user type **External**.
2. **Branding:**
   - App name: `Myopic`
   - User support email and developer contact: yours
   - App logo: the square logo, at least 120 x 120 pixels (`web/brand/icon-512.png` once it is the real logo)
   - Application home page: `https://app.<domain>/`
   - Application privacy policy link: `https://app.<domain>/privacy`
   - Authorized domains: `<domain>`
3. **Data Access:** add only `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile` (the scopes `openid email profile`). Add nothing else: other scopes need a much longer review, and Myopic asks for none.

## 2. The two web clients

Under **Clients**, create two clients of type **Web application**. Each has one authorized redirect URI, exactly as written (no trailing slash). No JavaScript origins are needed.

| Client name | Authorized redirect URI |
|---|---|
| Myopic production | `https://app.<domain>/auth/google/callback` |
| Myopic staging | `https://app.staging.<domain>/auth/google/callback` |

Google shows a client's secret only when it is created: copy it straight into the host's secrets.

## 3. The host's secrets

Set these in the hosting provider's secret store, separately for production and staging. Never put them in the repository, an email or a chat.

| Name | Production | Staging |
|---|---|---|
| `GOOGLE_CLIENT_ID` | the production client's id | the staging client's id |
| `GOOGLE_CLIENT_SECRET` | the production client's secret | the staging client's secret |
| `APP_ORIGIN` | `https://app.<domain>` | `https://app.staging.<domain>` |

`APP_ORIGIN` must be a host name, never an IP address (passkeys don't work on one), and match the redirect URI's start. Leave `OIDC_ISSUER` unset. Leave `MYOPIC_TECH_SIGNIN` unset (off) in version 2.0. Restart the server after a change. Until the three values are set, the sign-in screen says "Sign-in isn't set up yet."

## 4. Brand verification and test users

1. **Test users (staging).** While the publishing status is **Testing**, only the accounts listed under **Audience > Test users** can sign in: add everyone who will try staging. The list belongs to the project, so it covers both clients.
2. **Publish and verify.** Before real shops use it: **Audience > Publish app**, then **Verify branding** (under **Branding**). Verification takes days, so submit early. Until it passes, Google's sign-in screen may not show the Myopic name and logo.
3. Once published, the test user list no longer limits anyone, on staging too. Myopic still lets in only people who were invited.

## 5. The first admin

On the server (or anywhere with the database's app-role address in `DATABASE_URL`), after the migrations have run and the shop exists:

```
node shop-web/apps/api/dist/main.js invite --shop <slug> <email>
```

It prints `Invited <email> to <slug> as Admin; it lasts 7 days.` No email is sent: tell the person to open `https://app.<domain>/` and use **Continue with Google** with that address. At their first sign-in they set up a passkey (Face ID, Touch ID, Windows Hello or a security key). After that they invite everyone else on the **People** page.

## When a Google account is lost

This covers an account the person can no longer use, or one someone else may have got into. Myopic knows a person by their Google account, so a new account is a new person to it.

**Someone may have got into it:** another admin of the shop opens **People** and chooses **Remove** for that person. Their sessions end at once. Have them secure or replace the Google account, then invite the address they will use.

**The account is simply gone:** another admin opens **People**, invites the person's new Google email with the same role, and then removes the old entry. The person signs in with the new account and sets up a passkey.

**No other admin can do it** (the only admin, or all of them): run the `invite` command above with a different Google email. That person signs in, sets up a passkey, then removes the lost account on **People** and invites anyone else needed.

**Only the passkey is lost** (the Google account still works): another admin chooses **Reset passkeys** for that person, who then sets up a new one at the next sign-in. A shop with only one admin needs a second admin first: invite one with the `invite` command and `--role admin` (with a different Google email).

Each of these is in the shop's **Audit log**.
