/** Fetch wrapper with typed, human-readable errors. */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public fields: Record<string, string> = {},
    public code?: string,
  ) {
    super(message);
  }
}

const NETWORK_MESSAGE = 'We Could Not Reach The Server. Check Your Internet Connection And Try Again.';

export async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'same-origin',
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(NETWORK_MESSAGE, 0, {}, 'network');
  }
  const type = res.headers.get('content-type') ?? '';
  const body = type.includes('application/json') ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const message =
      (body && typeof body.error === 'string' && body.error) ||
      (res.status === 404 ? 'This Item Could Not Be Found.' : `The Server Returned An Error (${res.status}). Try Again In A Moment.`);
    throw new ApiError(message, res.status, body?.fields ?? {}, body?.code);
  }
  return body as T;
}
