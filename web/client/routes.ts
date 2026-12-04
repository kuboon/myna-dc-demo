/**
 * Every URL the app answers, in one place.
 *
 * `server/router.tsx` maps these to the controllers that answer them, and everything that links
 * reads `routes.home.href()` rather than rebuilding `${base}/` at each call site. The map is built
 * with the deploy prefix as its base, so hrefs are correct under a GitHub Pages repo sub-path or a
 * PR preview URL.
 */

import { get, route } from "@remix-run/fetch-router/routes";

import { base } from "./base.ts";

export const routes = route(base, {
  home: get("/"),
});
