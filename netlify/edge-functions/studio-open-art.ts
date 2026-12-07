import { getStore } from '@netlify/blobs';
import type { Config } from '@netlify/edge-functions';
import { checkBasicAuth, runningLocally } from '../edge-lib/basic-auth.mjs';
import { serveStudioArt } from '../edge-lib/studio-open-art.mjs';

/**
 * GET /admin/api/studio-open-art/<sceneId>/<style>/<panelId>
 *     → a retained studio scene's artwork at full size, streamed.
 *
 * For "Open existing design" in the studio. Everything worth reading is in
 * ../edge-lib/studio-open-art.mjs, which compose-tests drives directly: the
 * Basic Auth and internal-secret checks, and the rule that the blob key is read
 * out of the stored scene and never taken from the request.
 */
export default async (request: Request) => serveStudioArt(request, {
  env: (name: string) => Netlify.env.get(name) || '',
  getStore,
  checkBasicAuth,
  isLocal: runningLocally(Netlify.env),
});

export const config: Config = { path: '/admin/api/studio-open-art/*' };
