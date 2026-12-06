const test = require('node:test');
const assert = require('node:assert/strict');
const { createSession } = require('../src/main/services/backendApi');

test('backend session rejects empty, malformed and tokenless successful responses', async () => {
  const old = global.fetch;
  try {
    for (const body of ['null', '', '<html>error</html>', '{}', '{"token":""}']) {
      global.fetch = async () => new Response(body, { status: 200 });
      await assert.rejects(createSession('mc', 'hw'), { code: 'BACKEND_SESSION_INVALID' });
    }
    global.fetch = async (url, options) => {
      assert.equal(String(url), 'https://api-sgclient.carlitossg.com/api/auth/session');
      assert.equal(options.method, 'POST');
      return new Response('{"token":"valid","permissions":{}}');
    };
    assert.equal((await createSession('mc', 'hw')).token, 'valid');
    global.fetch = async () => new Response('{"code":"BANNED","error":"Blocked"}', { status: 403 });
    await assert.rejects(createSession('mc', 'hw'), { code: 'BANNED' });
  } finally { global.fetch = old; }
});
