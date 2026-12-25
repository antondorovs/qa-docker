const { test, expect } = require('@playwright/test');
const http = require('node:http');

const expectedServiceName = process.env.EXPECTED_SERVICE_NAME || 'demo-api';

function expectJsonResponse(response, status, expectedPayload) {
  expect(response.status()).toBe(status);
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['content-length']).toBe(
    String(Buffer.byteLength(JSON.stringify(expectedPayload))),
  );
  expect(response.headers()['content-type']).toBe('application/json; charset=utf-8');
  expect(response.headers()['referrer-policy']).toBe('no-referrer');
  expect(response.headers()['x-frame-options']).toBe('DENY');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  expect(response.headers()['x-api-version']).toBe('1');
  expect(response.headers()['x-request-id']).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(response.headers()['x-service-name']).toBe(expectedServiceName);
}

test('health endpoint reports that the API is ready', async ({ request }) => {
  const response = await request.get('/health?source=playwright');
  const expectedPayload = {
    status: 'ok',
    service: expectedServiceName,
  };

  expectJsonResponse(response, 200, expectedPayload);
  expect(await response.json()).toEqual(expectedPayload);
});

test('readiness endpoint reports that the API can serve traffic', async ({ request }) => {
  const response = await request.get('/ready');
  const expectedPayload = {
    ready: true,
    service: expectedServiceName,
  };

  expectJsonResponse(response, 200, expectedPayload);
  expect(await response.json()).toEqual(expectedPayload);
});

test('readiness query parameters do not change the payload', async ({ request }) => {
  const response = await request.get('/ready?source=probe&verbose=true');
  const expectedPayload = {
    ready: true,
    service: expectedServiceName,
  };

  expectJsonResponse(response, 200, expectedPayload);
  expect(await response.json()).toEqual(expectedPayload);
});

test('readiness supports HEAD probes without a body', async ({ request }) => {
  const getResponse = await request.get('/ready');
  const headResponse = await request.head('/ready');
  const expectedPayload = {
    ready: true,
    service: expectedServiceName,
  };

  expectJsonResponse(headResponse, 200, expectedPayload);
  expect(headResponse.headers()['content-length']).toBe(
    getResponse.headers()['content-length'],
  );
  expect(await headResponse.body()).toHaveLength(0);
});

test('readiness OPTIONS advertises probe methods without a body', async ({ request }) => {
  const response = await request.fetch('/ready', { method: 'OPTIONS' });

  expect(response.status()).toBe(204);
  expect(response.headers()['allow']).toBe('GET, HEAD, OPTIONS');
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['content-length']).toBeUndefined();
  expect(response.headers()['content-type']).toBeUndefined();
  expect(response.headers()['x-service-name']).toBe(expectedServiceName);
  expect(await response.body()).toHaveLength(0);
});

test('returns a known test user', async ({ request }) => {
  const response = await request.get('/users/1');
  const expectedPayload = {
    id: 1,
    name: 'Ada Lovelace',
    role: 'QA Engineer',
  };

  expectJsonResponse(response, 200, expectedPayload);
  expect(await response.json()).toEqual(expectedPayload);
});

test('returns the sample users list', async ({ request }) => {
  const response = await request.get('/users');
  const expectedPayload = [
    {
      id: 1,
      name: 'Ada Lovelace',
      role: 'QA Engineer',
    },
  ];

  expectJsonResponse(response, 200, expectedPayload);
  expect(await response.json()).toEqual(expectedPayload);
});

for (const pathname of ['/users', '/users/1', '/users/2']) {
  test(`query parameters cannot select or replace users at ${pathname}`, async ({ request }) => {
    const user = { id: 1, name: 'Ada Lovelace', role: 'QA Engineer' };
    const status = pathname === '/users/2' ? 404 : 200;
    const expectedPayload = pathname === '/users/2'
      ? { error: 'Not found' } : pathname === '/users' ? [user] : user;
    const query = new URLSearchParams([
      ['id', '2'], ['id', '1'], ['name', 'Replacement User'],
      ['role', 'Administrator'], ['path', '/users/1'],
    ]);
    const response = await request.get(`${pathname}?${query}`);

    expectJsonResponse(response, status, expectedPayload);
    expect(await response.json()).toEqual(expectedPayload);

    const usersResponse = await request.get('/users');
    expectJsonResponse(usersResponse, 200, [user]);
    expect(await usersResponse.json()).toEqual([user]);
    const userResponse = await request.get('/users/1');
    expectJsonResponse(userResponse, 200, user);
    expect(await userResponse.json()).toEqual(user);
  });
}

for (const pathname of ['/users', '/users/1']) {
  test(`Range requests preserve the complete JSON representation for ${pathname}`, async ({ request }) => {
    const user = { id: 1, name: 'Ada Lovelace', role: 'QA Engineer' };
    const expectedPayload = pathname === '/users' ? [user] : user;

    for (const range of ['bytes=0-0', 'bytes=0-1,4-5']) {
      for (const method of ['GET', 'HEAD']) {
        const response = await request.fetch(pathname, {
          method,
          headers: { Range: range },
        });

        expectJsonResponse(response, 200, expectedPayload);
        expect(response.headers()['content-range']).toBeUndefined();
        if (method === 'HEAD') {
          expect(await response.body()).toHaveLength(0);
        } else {
          expect(await response.json()).toEqual(expectedPayload);
        }
      }
    }
  });

  test(`HEAD preserves the user representation headers for ${pathname}`, async ({ request }) => {
    const user = { id: 1, name: 'Ada Lovelace', role: 'QA Engineer' };
    const expectedPayload = pathname === '/users' ? [user] : user;
    const getResponse = await request.get(pathname);
    const headResponse = await request.head(`${pathname}?source=probe`);

    expectJsonResponse(getResponse, 200, expectedPayload);
    expect(await getResponse.json()).toEqual(expectedPayload);
    expectJsonResponse(headResponse, 200, expectedPayload);
    expect(headResponse.headers()['content-length']).toBe(
      getResponse.headers()['content-length'],
    );
    expect(await headResponse.body()).toHaveLength(0);
  });

  test(`OPTIONS discovers methods without a user representation for ${pathname}`, async ({ request }) => {
    const response = await request.fetch(`${pathname}?source=discovery`, { method: 'OPTIONS' });
    const getResponse = await request.get(pathname);

    expect(response.status()).toBe(204);
    expect(response.headers().allow).toBe('GET, HEAD, OPTIONS');
    expect(response.headers()['content-length']).toBeUndefined();
    expect(response.headers()['content-type']).toBeUndefined();
    for (const header of [
      'cache-control', 'referrer-policy', 'x-frame-options',
      'x-content-type-options', 'x-api-version', 'x-service-name',
    ]) {
      expect(response.headers()[header]).toBe(getResponse.headers()[header]);
    }
    expect(response.headers()['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(response.headers()['x-request-id']).not.toBe(getResponse.headers()['x-request-id']);
    expect(await response.body()).toHaveLength(0);
  });
}

test('supports HEAD without returning a response body', async ({ request }) => {
  const getResponse = await request.get('/health');
  const headResponse = await request.head('/health');
  const expectedPayload = {
    status: 'ok',
    service: expectedServiceName,
  };

  expectJsonResponse(getResponse, 200, expectedPayload);
  expectJsonResponse(headResponse, 200, expectedPayload);
  expect(headResponse.headers()['content-length']).toBe(
    getResponse.headers()['content-length'],
  );
  expect(await headResponse.text()).toBe('');
});

test('advertises supported methods with OPTIONS', async ({ request }) => {
  const response = await request.fetch('/health', { method: 'OPTIONS' });

  expect(response.status()).toBe(204);
  expect(response.headers()['allow']).toBe('GET, HEAD, OPTIONS');
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['content-length']).toBeUndefined();
  expect(response.headers()['content-type']).toBeUndefined();
  expect(response.headers()['referrer-policy']).toBe('no-referrer');
  expect(response.headers()['x-frame-options']).toBe('DENY');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  expect(response.headers()['x-api-version']).toBe('1');
  expect(response.headers()['x-request-id']).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(response.headers()['x-service-name']).toBe(expectedServiceName);
  expect(await response.text()).toBe('');
});

test('returns a JSON 404 for OPTIONS on an unknown route', async ({ request }) => {
  const response = await request.fetch('/missing', { method: 'OPTIONS' });
  const expectedPayload = {
    error: 'Not found',
  };

  expectJsonResponse(response, 404, expectedPayload);
  expect(response.headers().allow).toBe('GET, HEAD, OPTIONS');
  expect(await response.json()).toEqual(expectedPayload);
});

test('assigns a unique ID to each request', async ({ request }) => {
  const firstResponse = await request.get('/health');
  const secondResponse = await request.get('/health');

  const expectedPayload = {
    status: 'ok',
    service: expectedServiceName,
  };

  expectJsonResponse(firstResponse, 200, expectedPayload);
  expectJsonResponse(secondResponse, 200, expectedPayload);
  expect(firstResponse.headers()['x-request-id']).not.toBe(
    secondResponse.headers()['x-request-id'],
  );
});

test('client request IDs cannot replace server-generated response IDs', async ({ request }) => {
  const suppliedId = '12345678-1234-4234-8234-123456789abc';
  const cases = [
    { method: 'GET', path: '/health', status: 200 },
    { method: 'HEAD', path: '/health', status: 200 },
    { method: 'OPTIONS', path: '/health', status: 204 },
    { method: 'GET', path: '/missing', status: 404 },
    { method: 'POST', path: '/users/1', status: 405 },
  ];
  const responseIds = [];

  for (const { method, path, status } of cases) {
    const response = await request.fetch(path, {
      method,
      headers: { 'X-Request-Id': suppliedId },
    });
    const responseId = response.headers()['x-request-id'];
    expect(response.status()).toBe(status);
    expect(responseId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(responseId).not.toBe(suppliedId);
    responseIds.push(responseId);
  }
  expect(new Set(responseIds).size).toBe(cases.length);
});

test('returns 404 for an unknown route', async ({ request }) => {
  const response = await request.get('/missing');
  const expectedPayload = {
    error: 'Not found',
  };

  expectJsonResponse(response, 404, expectedPayload);
  expect(await response.json()).toEqual(expectedPayload);
});

for (const pathname of ['/users/2', '/users/01', '/users/1/', '/users/1/details']) {
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    test(`unregistered user path ${pathname} returns 404 for ${method}`, async ({ request }) => {
      const response = await request.fetch(pathname, { method });
      const expectedPayload = { error: 'Not found' };

      expectJsonResponse(response, 404, expectedPayload);
      if (method === 'OPTIONS') {
        expect(response.headers().allow).toBe('GET, HEAD, OPTIONS');
      }
      if (method === 'HEAD') {
        expect(await response.body()).toHaveLength(0);
      } else {
        expect(await response.json()).toEqual(expectedPayload);
      }
    });
  }
}

for (const pathname of ['/ready/', '/ready/details', '/Ready']) {
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    test(`unregistered readiness path ${pathname} returns 404 for ${method}`, async ({ request }) => {
      const response = await request.fetch(pathname, { method });
      const expectedPayload = { error: 'Not found' };

      expectJsonResponse(response, 404, expectedPayload);
      if (method === 'OPTIONS') {
        expect(response.headers().allow).toBe('GET, HEAD, OPTIONS');
      }
      if (method === 'HEAD') {
        expect(await response.body()).toHaveLength(0);
      } else {
        expect(await response.json()).toEqual(expectedPayload);
      }

      const readiness = await request.get('/ready');
      const expectedReadiness = { ready: true, service: expectedServiceName };
      expectJsonResponse(readiness, 200, expectedReadiness);
      expect(await readiness.json()).toEqual(expectedReadiness);
    });
  }
}

for (const pathname of ['/constructor', '/toString', '/__proto__']) {
  for (const method of ['GET', 'OPTIONS']) {
    test(`returns 404 for ${method} object property path ${pathname}`, async ({ request }) => {
      const response = await request.fetch(pathname, { method });
      const expectedPayload = {
        error: 'Not found',
      };

      expectJsonResponse(response, 404, expectedPayload);
      if (method === 'OPTIONS') {
        expect(response.headers().allow).toBe('GET, HEAD, OPTIONS');
      }
      expect(await response.json()).toEqual(expectedPayload);
    });
  }
}

for (const pathname of ['/missing', '/constructor', '/toString', '/__proto__']) {
  test(`HEAD preserves the 404 representation headers for ${pathname}`, async ({ request }) => {
    const getResponse = await request.get(pathname);
    const headResponse = await request.head(pathname);
    const expectedPayload = { error: 'Not found' };

    expectJsonResponse(getResponse, 404, expectedPayload);
    expect(await getResponse.json()).toEqual(expectedPayload);
    expectJsonResponse(headResponse, 404, expectedPayload);
    expect(headResponse.headers()['content-length']).toBe(
      getResponse.headers()['content-length'],
    );
    expect(await headResponse.body()).toHaveLength(0);
  });
}

for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  for (const pathname of ['/health', '/ready', '/users', '/users/1', '/missing']) {
    test(`rejects unsupported ${method} requests to ${pathname}`, async ({ request }) => {
      const response = await request.fetch(pathname, {
        method,
        data: { id: 2, name: 'Replacement User', role: 'Administrator' },
      });
      const expectedPayload = {
        error: 'Method not allowed',
      };

      expectJsonResponse(response, 405, expectedPayload);
      expect(response.headers().allow).toBe('GET, HEAD, OPTIONS');
      expect(await response.json()).toEqual(expectedPayload);

      if (pathname === '/ready') {
        const readiness = await request.get('/ready');
        const expectedReadiness = { ready: true, service: expectedServiceName };
        expectJsonResponse(readiness, 200, expectedReadiness);
        expect(await readiness.json()).toEqual(expectedReadiness);
      }

      const userResponse = await request.get('/users/1');
      expect(userResponse.status()).toBe(200);
      expect(await userResponse.json()).toEqual({
        id: 1,
        name: 'Ada Lovelace',
        role: 'QA Engineer',
      });
      const usersResponse = await request.get('/users');
      expect(usersResponse.status()).toBe(200);
      expect(await usersResponse.json()).toEqual([
        { id: 1, name: 'Ada Lovelace', role: 'QA Engineer' },
      ]);
    });
  }
}

test('concurrent rejected writes cannot change users observed by readers', async ({ request }) => {
  const user = { id: 1, name: 'Ada Lovelace', role: 'QA Engineer' };
  const writes = ['POST', 'PUT', 'PATCH', 'DELETE'].flatMap((method) =>
    ['/users', '/users/1'].map((path) => ({ method, path })),
  );
  await Promise.all(writes.map(async ({ method, path }, index) => {
    const [writeResponse, listResponse, detailResponse] = await Promise.all([
      request.fetch(path, {
        method,
        data: { id: index + 2, name: `Replacement ${index}`, role: 'Administrator' },
      }),
      request.get('/users'),
      request.get('/users/1'),
    ]);

    expectJsonResponse(writeResponse, 405, { error: 'Method not allowed' });
    expect(writeResponse.headers().allow).toBe('GET, HEAD, OPTIONS');
    expect(await writeResponse.json()).toEqual({ error: 'Method not allowed' });
    expectJsonResponse(listResponse, 200, [user]);
    expect(await listResponse.json()).toEqual([user]);
    expectJsonResponse(detailResponse, 200, user);
    expect(await detailResponse.json()).toEqual(user);
  }));

  const finalList = await request.get('/users');
  expectJsonResponse(finalList, 200, [user]);
  expect(await finalList.json()).toEqual([user]);
  const finalDetail = await request.get('/users/1');
  expectJsonResponse(finalDetail, 200, user);
  expect(await finalDetail.json()).toEqual(user);
});

for (const pathname of ['//probe/ready', '//probe/users/1']) {
  test(`leading double-slash path ${pathname} cannot alias a registered route`, async ({ request, baseURL }) => {
    const target = new URL(baseURL);
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const response = await new Promise((resolve, reject) => {
        const outgoing = http.request({
          hostname: target.hostname, port: target.port, method,
          path: pathname, timeout: 5000,
        }, (incoming) => {
          const chunks = [];
          incoming.on('data', (chunk) => chunks.push(chunk));
          incoming.on('error', reject);
          incoming.on('end', () => resolve({
            status: () => incoming.statusCode,
            headers: () => incoming.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }));
        });
        outgoing.on('error', reject);
        outgoing.on('timeout', () => outgoing.destroy(new Error('Request timed out')));
        outgoing.end();
      });
      const expectedPayload = { error: 'Not found' };
      expectJsonResponse(response, 404, expectedPayload);
      if (method === 'OPTIONS') {
        expect(response.headers().allow).toBe('GET, HEAD, OPTIONS');
      }
      if (method === 'HEAD') {
        expect(response.body).toBe('');
      } else {
        expect(JSON.parse(response.body)).toEqual(expectedPayload);
      }
    }

    const readiness = await request.get('/ready');
    const expectedReadiness = { ready: true, service: expectedServiceName };
    expectJsonResponse(readiness, 200, expectedReadiness);
    expect(await readiness.json()).toEqual(expectedReadiness);
  });
}

for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
  test(`rejects a malformed ${method} request URL without stopping the API`, async ({ request, baseURL }) => {
    const response = await new Promise((resolve, reject) => {
      const target = new URL(baseURL);
      const outgoing = http.request({
        hostname: target.hostname,
        port: target.port,
        method,
        path: 'http://[',
        timeout: 5000,
      }, (incoming) => {
        const chunks = [];
        incoming.on('data', (chunk) => chunks.push(chunk));
        incoming.on('error', reject);
        incoming.on('end', () => resolve({
          status: () => incoming.statusCode,
          headers: () => incoming.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }));
      });
      outgoing.on('error', reject);
      outgoing.on('timeout', () => outgoing.destroy(new Error('Request timed out')));
      outgoing.end();
    });
    const expectedPayload = { error: 'Invalid request URL' };

    expectJsonResponse(response, 400, expectedPayload);
    if (method === 'HEAD') {
      expect(response.body).toBe('');
    } else {
      expect(JSON.parse(response.body)).toEqual(expectedPayload);
    }
    if (method === 'POST' || method === 'OPTIONS') {
      expect(response.headers().allow).toBe('GET, HEAD, OPTIONS');
    }

    const healthResponse = await request.get('/health');
    const expectedHealth = { status: 'ok', service: expectedServiceName };
    expectJsonResponse(healthResponse, 200, expectedHealth);
    expect(await healthResponse.json()).toEqual(expectedHealth);
  });
}

test('mixed responses preserve framing on a reused HTTP connection', async ({ baseURL }) => {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const health = { status: 'ok', service: expectedServiceName };
  const user = { id: 1, name: 'Ada Lovelace', role: 'QA Engineer' };
  const cases = [
    { method: 'GET', path: '/health', status: 200, payload: health },
    { method: 'GET', path: 'http://proxy-target.test/health?source=proxy', status: 200, payload: health },
    { method: 'HEAD', path: 'http://proxy-target.test/health', status: 200, payload: health },
    { method: 'OPTIONS', path: 'http://proxy-target.test/health', status: 204 },
    {
      method: 'GET', path: 'http://proxy-target.test/missing', status: 404,
      payload: { error: 'Not found' },
    },
    { method: 'HEAD', path: '/health', status: 200, payload: health },
    { method: 'OPTIONS', path: '/health', status: 204 },
    { method: 'GET', path: '/missing', status: 404, payload: { error: 'Not found' } },
    { method: 'HEAD', path: '/missing', status: 404, payload: { error: 'Not found' } },
    { method: 'OPTIONS', path: '/missing', status: 404, payload: { error: 'Not found' } },
    {
      method: 'POST', path: '/users/1', status: 405,
      payload: { error: 'Method not allowed' },
      data: JSON.stringify({ id: 2, name: 'Replacement User', role: 'Administrator' }),
    },
    {
      method: 'POST', path: '/ready', status: 405,
      payload: { error: 'Method not allowed' },
      data: ['{"ready":false,', '"service":"replacement"}'],
    },
    ...['PUT', 'PATCH', 'DELETE'].map((method) => ({
      method, path: '/users/1', status: 405,
      payload: { error: 'Method not allowed' },
      data: ['{"id":2,"name":"Replacement User",', '"role":"Administrator"}'],
    })),
    {
      method: 'GET', path: '/ready', status: 200,
      payload: { ready: true, service: expectedServiceName },
    },
    { method: 'GET', path: 'http://[', status: 400, payload: { error: 'Invalid request URL' } },
    { method: 'HEAD', path: 'http://[', status: 400, payload: { error: 'Invalid request URL' } },
    { method: 'GET', path: '/users/1', status: 200, payload: user },
    { method: 'GET', path: '/users', status: 200, payload: [user] },
  ];
  let connection;
  const requestIds = new Set();

  try {
    for (const { method, path, status, payload, data } of cases) {
      const response = await new Promise((resolve, reject) => {
        const outgoing = http.request(new URL(baseURL), {
          agent, method, path, timeout: 5000,
          headers: data ? {
            'Content-Type': 'application/json',
            ...(Array.isArray(data)
              ? { 'Transfer-Encoding': 'chunked' }
              : { 'Content-Length': Buffer.byteLength(data) }),
          } : {},
        }, (incoming) => {
          const socket = incoming.socket;
          const chunks = [];
          incoming.on('data', (chunk) => chunks.push(chunk));
          incoming.on('error', reject);
          incoming.on('end', () => resolve({
            status: () => incoming.statusCode,
            headers: () => incoming.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            socket,
          }));
        });
        outgoing.on('error', reject);
        outgoing.on('timeout', () => outgoing.destroy(new Error('Request timed out')));
        if (Array.isArray(data)) {
          for (const chunk of data) outgoing.write(chunk);
          outgoing.end();
        } else {
          outgoing.end(data);
        }
      });

      connection ??= response.socket;
      expect(response.socket).toBe(connection);
      const requestId = response.headers()['x-request-id'];
      expect(requestId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(requestIds.has(requestId)).toBe(false);
      requestIds.add(requestId);
      if (status === 204) {
        expect(response.status()).toBe(204);
        expect(response.headers()['content-length']).toBeUndefined();
        expect(response.headers()['content-type']).toBeUndefined();
      } else {
        expectJsonResponse(response, status, payload);
      }
      if (method === 'OPTIONS' || status === 405) {
        expect(response.headers().allow).toBe('GET, HEAD, OPTIONS');
      }
      if (method === 'HEAD' || status === 204) {
        expect(response.body).toBe('');
      } else {
        expect(JSON.parse(response.body)).toEqual(payload);
      }
    }
  } finally {
    agent.destroy();
  }
});

test('parallel requests receive distinct IDs across success and error responses', async ({ request }) => {
  const cases = [
    { method: 'GET', path: '/health', status: 200 },
    { method: 'HEAD', path: '/users/1', status: 200 },
    { method: 'OPTIONS', path: '/ready', status: 204 },
    { method: 'GET', path: '/missing', status: 404 },
    { method: 'HEAD', path: '/missing', status: 404 },
    { method: 'OPTIONS', path: '/missing', status: 404 },
    { method: 'POST', path: '/users/1', status: 405 },
    { method: 'DELETE', path: '/health', status: 405 },
  ];
  const requests = Array.from({ length: 4 }, () => cases).flat();
  const responses = await Promise.all(requests.map(async ({ method, path, status }) => {
    const response = await request.fetch(path, { method });
    expect(response.status()).toBe(status);
    expect(response.headers()['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(response.headers()['x-service-name']).toBe(expectedServiceName);
    if (method === 'HEAD' || status === 204) {
      expect(await response.body()).toHaveLength(0);
    }
    return response;
  }));
  const requestIds = responses.map((response) => response.headers()['x-request-id']);
  expect(new Set(requestIds).size).toBe(requests.length);
});
