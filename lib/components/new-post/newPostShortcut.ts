/**
 * The query the home-screen "New post" shortcut (`app/manifest.ts`) opens
 * `/app` with; `NewPostProvider` acts on it once and drops it.
 */
export const NEW_POST_QUERY_PARAM = 'new-post'
export const NEW_POST_SHORTCUT_URL = `/app?${NEW_POST_QUERY_PARAM}`
