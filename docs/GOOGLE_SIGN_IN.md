# Continue with Google (ISP staff)

ISP staff can sign in with Google after they connect their Google account. It is off until two
variables are set on the API. Customers, resellers and the NetPort platform team cannot use it.

**Status:** tested against a local stand-in for Google (`backend/test/google-sign-in.e2e-spec.ts`).
Signing in with the real Google has **not been verified** yet: do the check at the end first.

## 1. Google Cloud Console

1. Open <https://console.cloud.google.com> and create a project for NetPort, or choose the one you have.
2. **OAuth consent screen** (also called Google Auth Platform: Branding, Audience and Data access):
   - User type: **External**.
   - App name, support email and developer contact: NetPort's own.
   - Home page `https://<web address>`, privacy policy `https://<web address>/legal/privacy`, terms `https://<web address>/legal/terms`.
   - Authorised domain: the main domain of the API and the web app.
   - Scopes: only `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`. Add no others: these need no review by Google.
   - While the app is in **Testing**, only the test users you list can sign in. Press **Publish app** to open it to all staff.
3. **Credentials, Create credentials, OAuth client ID**:
   - Application type: **Web application**.
   - Authorised JavaScript origins: leave empty.
   - Authorised redirect URIs: exactly one, `<API_PUBLIC_URL>/auth/google/callback`, for example
     `https://api.example.com/auth/google/callback`. It is the address of the **API**, not of the web app, with https and no slash at the end.
   - ISP sub-domains and ISPs' own domains need nothing here: people return to them through the API.
4. Keep the client ID and client secret for step 2. Never put them in the repository, a ticket or a chat.

Use a separate OAuth client for staging, with the staging API's address.

## 2. Render (API service, Environment)

| Variable | What goes in |
|---|---|
| `GOOGLE_CLIENT_ID` | The client ID. Ends with `.apps.googleusercontent.com` |
| `GOOGLE_CLIENT_SECRET` | The client secret |
| `API_PUBLIC_URL` | Already set. Must match the redirect address above |
| `STAGING_ALLOWED_HOSTS` | Staging only: add `oauth2.googleapis.com,www.googleapis.com` |

Set both Google variables or neither: with only one the API refuses to start and says which is missing.
Nothing is needed on Vercel. Set them in the Render dashboard, not by changing a blueprint.

To turn it off, remove both variables. Connected accounts stay stored, and people use their password.
Anyone who accepted an invitation with Google and never set a password uses **Forgot password?**.

## 3. How it behaves

- Someone who already has an account signs in as usual, then opens **Sign-in & security, Connect Google**. They confirm with their password, or their second step if they have one. They get an email about it.
- Someone invited can press **Continue with Google** on the invitation. Google must have verified the email and it must be the invited one.
- Accounts are never joined because the email is the same. A Google account nobody connected creates nothing and gets a clear message.
- Two-step sign-in, suspension and the choice between ISPs work as with a password.
- One Google account per person; a second is refused until the first is disconnected. Disconnecting needs a password to be set.

## 4. Check with the real Google

1. Sign in with a password, connect Google, sign out, press **Continue with Google**: you are in.
2. Do the same from an ISP's own address: you come back to that address.
3. Use a Google account that is not connected: you get the message and no account.
4. With two-step sign-in on, the code is still asked for.

If Google shows `redirect_uri_mismatch`, the address in step 1.3 differs from `API_PUBLIC_URL`.
