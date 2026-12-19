import { isEmailNotificationOn } from './notificationChannelDefaults'

describe('isEmailNotificationOn', () => {
  it('keeps post alerts, ended polls and edits off email until turned on', () => {
    for (const type of ['status', 'poll', 'update']) {
      expect(isEmailNotificationOn(undefined, type)).toBe(false)
      expect(isEmailNotificationOn({ [type]: true }, type)).toBe(true)
    }
  })

  it('emails every other kind, new reports included, until turned off', () => {
    for (const type of ['like', 'follow', 'admin_report']) {
      expect(isEmailNotificationOn({}, type)).toBe(true)
      expect(isEmailNotificationOn({ [type]: false }, type)).toBe(false)
    }
  })
})
