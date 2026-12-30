# Parishka · Automations

A standalone, dependency-light personal dashboard intended for **automations.parishka.com**. It does not rely on ChatGPT, AI, a subscription or a hosted database.

The interface is derived from the supplied Dreamscape Obsidian CSS. Black Kiyrand is used for the top-level title only; Poppins is used for operational text, with the original paper and charcoal colours. The title gradient comes directly from the consolidated CSS. Colours elsewhere indicate action, state or error rather than decorating cards.

## Start in VS Code — no deployment

1. Extract this folder and open it in VS Code.
2. Open its integrated terminal. Ensure Node.js 22 or later is installed.
3. Run:

   ```powershell
   npm run dev
   ```

4. Open http://127.0.0.1:4173. The clearly marked local demo has four fictional tasks.
5. Preview, import one, run all, and stop a run if desired. The demo resets when the process is restarted. Nothing is sent to Todoist or Notion.
6. To run the automated checks: `npm test`.

No npm installation is needed for local preview or tests. There is no secret file or real task data in the repo.

## Repository structure

```text
docs/                     Static GitHub Pages site
  index.html              Main automation UI
  thought-sync-preview.html  Separate offline prototype (no live calls)
  assets/
    style.css             Dreamscape visual system shared by pages
    app.js                Dashboard event handling and rendering
    controller.js         Preview and sequential import logic
    fonts/                Fonts extracted from your supplied CSS
  CNAME                   Desired custom hostname
worker/
  index.mjs               Cloudflare API, fixed routes and service binding
  access.mjs              Verifies Cloudflare Access owner JWTs
scripts/dev.mjs           Isolated demo server
test/                     Offline transfer and security tests
wrangler.toml             Worker configuration template
.vscode/                  VS Code task definitions
```

The website does not show a control-token field. A Cloudflare Access session authenticates you. The existing Inbox Worker's control token is stored in the new API Worker's encrypted secret and used solely server-to-server. The existing Todoist/Notion integration tokens stay in the Inbox Worker.

## Later, only when you choose to deploy

Do not deploy the old ChatGPT Site or attach the hostname to it. The following establishes a GitHub Pages origin and uses Cloudflare Access and a Worker route on the same hostname. No CORS or browser-stored secret is required.

### 1. GitHub Pages

- Create the GitHub repo (for example, `parishka-automations`). The public HTML and JS contain no real tasks or credentials. GitHub Pages can expose static files even when a repository is private; never commit secrets to it.
- In repository Settings → Pages, select Deploy from a branch, `main`, folder `/docs`.
- Set Custom domain to `automations.parishka.com`. The included `docs/CNAME` declares it.
- In Cloudflare DNS, create only the new `automations` CNAME pointing to `<your-github-username>.github.io` (not the repository URL). Verify GitHub's domain ownership and HTTPS as prompted. Start DNS-only if needed for GitHub's checks; after certificates and HTTPS work, enable Cloudflare proxying for this hostname so its dedicated Worker route and Access can operate. Avoid modifying existing subdomains. If a conflicting record already exists, inspect it first.
- Use proper HTTPS origin validation (Full strict when configured for the hostname) and avoid changing a domain-wide TLS setting blindly.

### 2. Cloudflare Access

Create a self-hosted Access application for **automations.parishka.com**, covering all paths. Use a policy allowing only your own email, with one-time PIN or your preferred existing identity provider. Do not create a bypass or public policy. This is independent of ChatGPT. Set up Access before granting the API any upstream credential.

Copy the team's HTTPS domain (for example, `https://your-team.cloudflareaccess.com`) and the application audience tag (AUD) from Access.

In `wrangler.toml`, replace `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` with those exact values. The existing service name is `todoist-inbox-notion`, with an expected destination of `parishka • thoughts`. Change these only if your actual Cloudflare configuration differs.

### 3. Deploy the separate API Worker

The repo already includes the route `automations.parishka.com/api/*`, the existing Inbox Worker binding, and no workers.dev public endpoint. It never alters the existing Inbox Worker.

In VS Code's terminal, after signing in to Wrangler:

```powershell
npx wrangler@latest login
npm run deploy:api
npx wrangler@latest secret put ALLOWED_EMAIL
npx wrangler@latest secret put CONTROL_TOKEN
```

For ALLOWED_EMAIL, enter the exact email allowed in Access. For CONTROL_TOKEN, paste the current server-to-server token of your existing Inbox Worker. Since it previously appeared in chat, rotate that token in the existing Worker before using it for long-term operation; configure the same new value in this API Worker. Do not commit either secret. You enter the token only in the deployment CLI (or in Cloudflare's encrypted Variables and Secrets setting), never on your automation page.

Until all settings are correct, the API fails closed. The Worker validates the CF Access JWT signature, expiry, audience, issuer and owner email, checks the public hostname, enforces same-origin POST, and forwards only GET /preview and POST /import. Make sure your Access login protects the hostname, and that GitHub Pages and Cloudflare are serving it with HTTPS.

### 4. First live test

- Open https://automations.parishka.com and sign in via Cloudflare Access.
- Choose Preview Inbox. Confirm it returns the current Inbox count and destination. Preview performs no writes.
- Confirm the single import behaviour in both Todoist and Notion before using Import all. This dashboard assumes the API contract you previously tested: GET /preview returns inbox, destination and sample; POST /import with no body returns the one moved ID and remaining count. If a different version of the Inbox Worker is deployed, the dashboard will reject mismatched responses rather than guessing.
- Import all processes a bounded count one operation at a time; it stops on uncertain results and never automatically retries a write. Keep the page open, don't edit the Inbox concurrently, and verify both apps if a response is uncertain. No background jobs are created.

## Fonts

The fonts are extracted directly from your supplied CSS. Poppins is distributed under the SIL Open Font License; see `docs/assets/fonts/OFL-Poppins.txt`. Black Kiyrand's supplied font metadata says "Just for personal use." It is included in your local copy for your requested visual consistency but is intentionally gitignored by default. Before publishing it via GitHub Pages, ensure you have the appropriate webfont distribution rights. If permitted, explicitly track it; otherwise the title uses the locally installed font when available, with a serif fallback. Local preview uses the supplied font without external network calls.

## References

- GitHub Pages custom domains: https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site
- GitHub Pages HTTPS: https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https
- Cloudflare Worker routes: https://developers.cloudflare.com/workers/configuration/routing/routes/
- Cloudflare Access JWT validation: https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/

No GitHub, Cloudflare or Todoist/Notion changes are made by the local development server or automated tests.
