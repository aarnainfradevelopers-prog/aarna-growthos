import { one } from './db.js';
import { HttpError } from './errors.js';

/** Fixed-window rate limiter in the database — shared across processes and restarts without Redis. */
export async function hit(bucket: string, max: number, windowSeconds: number, message = 'Too many requests. Wait a few minutes and try again.'): Promise<void> {
  const row = await one<{ hits: number }>(
    `INSERT INTO rate_limits (bucket, hits, window_start) VALUES (:b, 1, NOW())
     ON CONFLICT (bucket) DO UPDATE SET
       hits = CASE WHEN rate_limits.window_start < NOW() - make_interval(secs => :w) THEN 1 ELSE rate_limits.hits + 1 END,
       window_start = CASE WHEN rate_limits.window_start < NOW() - make_interval(secs => :w) THEN NOW() ELSE rate_limits.window_start END
     RETURNING hits`,
    { b: bucket.slice(0, 120), w: windowSeconds },
  );
  if (Number(row?.hits ?? 0) > max) throw new HttpError(429, message, {}, 'rate_limited');
}
