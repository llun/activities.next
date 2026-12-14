import type { EditedPosts } from '@/lib/components/photo-editor/PhotoEditorDialog'

/**
 * Whether a posted photo's post shows the file the photo editor just saved.
 *
 * `posts` names the posts by their stored ids, not the client id a gallery
 * item or dialog item carries, so it is read by count: the post shows the
 * new file only when the save updated every post and skipped none. "Gallery
 * only", an unchanged render and a save recovered after a lost answer all
 * report no posts, and are taken as the post keeping an earlier file, which
 * keeps a focal point off it rather than federating one measured on another
 * image.
 */
export const postShowsEditedFile = (posts: EditedPosts) =>
  posts.updated.length > 0 && posts.skipped.length === 0
