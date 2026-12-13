// "Admin" / "User": the stored role is a lowercase key ("admin"), the details
// list shows it as a label. An account without a role is a regular user.
export const formatAccountRole = (role?: string | null): string => {
  const value = role?.trim()
  if (!value) return 'User'
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`
}
