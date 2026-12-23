// What an upload that does not fit is refused with. Client components import
// it to turn the page it names into a link.

const DOES_NOT_FIT = 'This does not fit in your storage.'

/** The page of a paid plan, as the message for its members names it. */
export const PLAN_PAGE_NAME = 'Plan & payment'

export const getStorageFullMessage = (canGetMore: boolean): string =>
  canGetMore
    ? `${DOES_NOT_FIT} You can get more under ${PLAN_PAGE_NAME}.`
    : DOES_NOT_FIT

/** Whether the server refused an upload for want of storage. */
export const isStorageFullMessage = (message: string): boolean =>
  message.includes(DOES_NOT_FIT)
