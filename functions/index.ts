import { createDatabaseClient, createSiteContext, errorResponse } from './_qoder/backend.mjs';
import { createApplication } from './routes.mjs';

// The accounts, sessions and visit counts belong to this application, so its own
// session and visitor cookies must reach the Function. No platform identity is
// consulted for authorization anywhere in this app.
const handle = createApplication({
  db: createDatabaseClient(),
  origin: () => Deno.env.get('APP_ORIGIN'),
});

Deno.serve(async (request) => {
  let context;
  try {
    context = createSiteContext(request, { forwardApplicationCredentials: true });
    return await handle(context);
  } catch (error) {
    return errorResponse(error, context?.requestId);
  }
});
