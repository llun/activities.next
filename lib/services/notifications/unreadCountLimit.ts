// The most unread notifications the web counts, wherever it counts them: the
// server render, the app's bootstrap and the menu's own refresh. One number, so
// a refresh never changes what the menu says about an unchanged backlog.
// Dependency-free: the web client imports it.
export const MAX_UNREAD_COUNT = 1000
