export async function getHealth() {
  try {
    const response = await fetch('/api/health');
    const body = await response.json();
    if (body.ok) return { status: 'connected' };
    if (body.error) return { status: 'unavailable', message: body.error.message };
  } catch {
    // No answer, or not JSON: the Vite proxy sends an empty reply when the server is down.
  }
  return { status: 'unreachable' };
}
