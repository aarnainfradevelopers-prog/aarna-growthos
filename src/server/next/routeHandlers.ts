import { nodeHandler } from './adapter.js';

/** Every HTTP method, wired to the API (used by app/api, app/setup, app/setup-admin, app/robots.txt). */
export const handlers = {
  GET: nodeHandler,
  HEAD: nodeHandler,
  POST: nodeHandler,
  PUT: nodeHandler,
  PATCH: nodeHandler,
  DELETE: nodeHandler,
  OPTIONS: nodeHandler,
};
