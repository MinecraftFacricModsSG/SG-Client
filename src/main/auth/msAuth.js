// Microsoft -> Xbox Live -> XSTS -> Minecraft Services.
//
// Initial login: opens the person's default browser (Authorization Code +
// PKCE) instead of an embedded window inside the launcher. This means it
// reuses whatever Microsoft session is already active in their normal
// browser — if they're already signed in there, this can complete almost
// instantly with no password prompt at all.
//
// To catch the redirect after login, we spin up a tiny local HTTP server on
// a random free port (127.0.0.1) just long enough to receive that one
// request. Microsoft ignores the port number when matching localhost/
// 127.0.0.1 redirect URIs — only the path has to match what's registered in
// Azure — so we don't need to register a fixed port ahead of time.
//
// Every subsequent app launch: silent, using the saved refresh token, no
// browser and no window involved at all.

const http = require('http');
const crypto = require('crypto');
const { shell } = require('electron');
const { MS_CLIENT_ID, MS_AUTHORITY, MS_SCOPE } = require('../config');

const AUTHORIZE_URL = `${MS_AUTHORITY}/oauth2/v2.0/authorize`;
const TOKEN_URL = `${MS_AUTHORITY}/oauth2/v2.0/token`;
const XBL_AUTH_URL = 'https://user.auth.xboxlive.com/user/authenticate';
const XSTS_AUTH_URL = 'https://xsts.auth.xboxlive.com/xsts/authorize';
const MC_LOGIN_URL = 'https://api.minecraftservices.com/authentication/login_with_xbox';
const MC_PROFILE_URL = 'https://api.minecraftservices.com/minecraft/profile';

const LOOPBACK_PATH = '/callback';
let cancelActiveLogin = null;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

function base64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function generatePkcePair() {
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function buildAuthorizeUrl(codeChallenge, redirectUri, state, chooseAccount = false) {
  const params = new URLSearchParams({
    client_id: MS_CLIENT_ID,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: MS_SCOPE,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    // "state" aleatorio: el callback local solo acepta la respuesta del login
    // que abrimos nosotros (protege contra CSRF en el servidor de loopback).
    state
    // No "prompt" on purpose: if there's already a Microsoft session active
    // in the browser, this lets it continue on its own instead of forcing
    // an account picker every single time.
  });

  if (chooseAccount) params.set('prompt', 'select_account');
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

// Starts a one-shot local server: it answers exactly one request (the
// redirect Microsoft sends after login), replies with a simple "you can
// close this tab" page, and shuts itself down.
function startLoopbackServer(expectedState) {
  return new Promise((resolveServer, rejectServer) => {
    let resolveCode;
    let rejectCode;
    const codePromise = new Promise((res, rej) => {
      resolveCode = res;
      rejectCode = rej;
    });

    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');

      if (url.pathname !== LOOPBACK_PATH) {
        res.writeHead(404);
        res.end();
        return;
      }

      if (url.searchParams.get('state') !== expectedState) {
        // No es la respuesta de nuestro login (o es un intento de CSRF): se
        // ignora y se sigue esperando la buena.
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Invalid login state.');
        return;
      }

      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');
      const errorDescription = url.searchParams.get('error_description');

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
        'Cache-Control': 'no-store'
      });
      const title = code ? 'You can close this tab' : 'Login failed';
      const body = code ? 'Go back to SG-Client — it will continue automatically.' : (errorDescription || error || 'Something went wrong.');
      res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>SG-Client</title></head>
        <body style="margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,'Segoe UI',sans-serif;background:#15171e;color:#eceaf3;">
          <div style="text-align:center;max-width:420px;padding:32px;">
            <div style="font-weight:800;font-size:15px;color:#a985ff;margin-bottom:18px;">SG-Client</div>
            <h2 style="margin:0 0 10px;font-size:22px;">${escapeHtml(title)}</h2>
            <p style="margin:0;color:#9599ab;line-height:1.5;">${escapeHtml(body)}</p>
          </div>
        </body></html>`);

      clearTimeout(timer);
      server.close();

      if (code) resolveCode(code);
      else rejectCode(new Error(errorDescription || error || 'Login was cancelled.'));
    });

    const timer = setTimeout(() => {
      server.close();
      rejectCode(new Error('Login timed out — nothing came back after 5 minutes.'));
    }, LOGIN_TIMEOUT_MS);

    // Botón "Cancelar" del launcher (si el jugador cerró el navegador).
    cancelActiveLogin = () => {
      clearTimeout(timer);
      server.close();
      rejectCode(new Error('Login cancelled.'));
    };
    codePromise.finally(() => { cancelActiveLogin = null; }).catch(() => {});

    server.on('error', (err) => {
      clearTimeout(timer);
      rejectServer(err);
      rejectCode(err);
    });

    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolveServer({ port, codePromise });
    });
  });
}

async function exchangeCodeForTokens(code, verifier, redirectUri) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: MS_CLIENT_ID,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      scope: MS_SCOPE
    })
  });

  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error((data && data.error_description) || 'Could not complete the login with Microsoft.');
  }

  return res.json();
}

async function refreshMsToken(refreshToken) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: MS_CLIENT_ID,
      refresh_token: refreshToken,
      scope: MS_SCOPE
    })
  });

  if (!res.ok) {
    const err = new Error('Your Microsoft session expired, sign in again.');
    err.code = 'AUTH_EXPIRED';
    throw err;
  }

  return res.json();
}

async function authenticateXboxLive(msAccessToken) {
  const res = await fetch(XBL_AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      Properties: {
        AuthMethod: 'RPS',
        SiteName: 'user.auth.xboxlive.com',
        RpsTicket: `d=${msAccessToken}`
      },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT'
    })
  });

  if (!res.ok) throw new Error('Xbox Live authentication failed.');
  return res.json();
}

async function authenticateXSTS(xblToken) {
  const res = await fetch(XSTS_AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      Properties: { SandboxId: 'RETAIL', UserTokens: [xblToken] },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT'
    })
  });

  const data = await res.json();

  if (!res.ok) {
    if (data.XErr === 2148916233) {
      throw new Error('This Microsoft account does not have an Xbox profile yet (create one at xbox.com).');
    }
    if (data.XErr === 2148916238) {
      throw new Error('This account belongs to a minor and needs to be part of a Microsoft family group.');
    }
    throw new Error('XSTS authentication failed.');
  }

  return data;
}

async function authenticateMinecraft(uhs, xstsToken) {
  const res = await fetch(MC_LOGIN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identityToken: `XBL3.0 x=${uhs};${xstsToken}` })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '(no response body)');
    throw new Error(`Login against Minecraft Services failed (HTTP ${res.status}): ${body}`);
  }

  return res.json();
}

async function getMinecraftProfile(mcAccessToken) {
  const res = await fetch(MC_PROFILE_URL, {
    headers: { Authorization: `Bearer ${mcAccessToken}` }
  });

  if (res.status === 404) {
    throw new Error('This Microsoft account does not own Minecraft: Java Edition.');
  }
  if (!res.ok) throw new Error('Could not fetch the Minecraft profile.');

  return res.json();
}

async function fullChainFromMsAccessToken(msAccessToken) {
  const xbl = await authenticateXboxLive(msAccessToken);
  const xblToken = xbl?.Token;
  const uhs = xbl?.DisplayClaims?.xui?.[0]?.uhs;
  if (!xblToken || !uhs) throw new Error('Xbox Live returned an invalid authentication response.');

  const xsts = await authenticateXSTS(xblToken);
  const xstsToken = xsts?.Token;
  if (!xstsToken) throw new Error('XSTS returned an invalid authentication response.');

  const mcAuth = await authenticateMinecraft(uhs, xstsToken);
  if (!mcAuth?.access_token || !Number.isFinite(mcAuth.expires_in)) throw new Error('Minecraft Services returned an invalid authentication response.');
  const profile = await getMinecraftProfile(mcAuth.access_token);
  if (!profile?.id || !profile?.name) throw new Error('Minecraft Services returned an invalid profile.');

  return {
    mcAccessToken: mcAuth.access_token,
    mcExpiresAt: Date.now() + mcAuth.expires_in * 1000,
    profile: { id: profile.id, name: profile.name }
  };
}

// Initial login: opens the system browser, waits for the redirect, exchanges
// the code for tokens, then runs the normal Xbox/XSTS/Minecraft chain.
async function startExternalLogin({chooseAccount=false} = {}) {
  const { verifier, challenge } = generatePkcePair();
  const state = base64url(crypto.randomBytes(16));
  const { port, codePromise } = await startLoopbackServer(state);
  const redirectUri = `http://127.0.0.1:${port}${LOOPBACK_PATH}`;

  const authUrl = buildAuthorizeUrl(challenge, redirectUri, state, chooseAccount);
  try { await shell.openExternal(authUrl); }
  catch (err) { cancelExternalLogin(); throw err; }

  const code = await codePromise;
  const tokenData = await exchangeCodeForTokens(code, verifier, redirectUri);
  if (!tokenData?.access_token || !tokenData?.refresh_token) throw new Error('Microsoft returned an invalid authentication response.');
  const chain = await fullChainFromMsAccessToken(tokenData.access_token);

  return { ...chain, msRefreshToken: tokenData.refresh_token };
}

// Runs on every launcher startup: silent, no browser, no window.
async function silentLogin(storedRefreshToken) {
  const tokenData = await refreshMsToken(storedRefreshToken);
  if (!tokenData?.access_token) throw new Error('Microsoft returned an invalid authentication response.');
  const chain = await fullChainFromMsAccessToken(tokenData.access_token);
  return { ...chain, msRefreshToken: tokenData.refresh_token || storedRefreshToken };
}

function cancelExternalLogin() {
  if (cancelActiveLogin) cancelActiveLogin();
}

module.exports = { startExternalLogin, silentLogin, cancelExternalLogin };
