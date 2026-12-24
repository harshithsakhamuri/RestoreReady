const SERVER_DOWN =
  'The server is not answering. Start the app with npm run dev and look for errors in the terminal.';

const failure = (status, code, message) => Object.assign(new Error(message), { status, code });

// Returns the server's JSON, or throws an Error with its message, code and HTTP status.
export async function api(path, { method = 'GET', body } = {}) {
  let response;
  let answer;
  try {
    response = await fetch(path, {
      method,
      headers: body && { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (response.status === 204) return null;
    answer = await response.json();
  } catch {
    // No answer, or not JSON: the Vite proxy sends an empty reply when the server is down.
    throw failure(response?.status, 'SERVER_UNREACHABLE', SERVER_DOWN);
  }
  if (response.ok) return answer;
  throw failure(response.status, answer.error?.code, answer.error?.message ?? SERVER_DOWN);
}
